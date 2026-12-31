import { mkdir, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout } from "node:timers/promises"

import { COPY_PART_MS } from "@workbench/contracts"
import { run } from "@workbench/programs"
import { z } from "zod"

import { HDR, PQ } from "./export-kinds.ts"
import { requireRoom } from "./full-disk.ts"
import type { JobInput } from "./jobs.ts"
import { HDR_TO_NORMAL } from "./normal-colour.ts"
import { opened, seekTo } from "./open-recording.ts"
import { RunningProgram } from "./running-program.ts"
import type { Tools } from "./tools.ts"

type CopyJob = JobInput<"copy">

const PART_S = COPY_PART_MS / 1000
/** A part is watched in here until it is whole. */
const MAKING_FOLDER = "making"
const PART_FILE = /^(\d+)\.mkv,/
const CLOSED_WITHIN_MS = 2000
const LOOK_AGAIN_MS = 10
/** A player can begin only at a whole picture, so one stands this often. */
const WHOLE_PICTURE_S = 0.5
/** The largest height that is watched. */
const PLAY_ROWS = 1080
/** Watched pictures are seen for a moment. Those for an export are encoded once more, so nothing may be lost here. */
const KINDS = {
  Play: { rows: `min(${PLAY_ROWS},ih)`, encoder: ["-preset", "superfast", "-crf", "20"] },
  Full: { rows: "ih", encoder: ["-preset", "veryfast", "-crf", "12"] },
  Hdr: { rows: "ih", encoder: ["-preset", "8", "-crf", "12", "-svtav1-params", "lp=2"] },
} as const
const NORMAL = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]

const soundsSchema = z.object({ streams: z.array(z.object({ codec_name: z.string().optional() })) })

/** The name of a part. It holds what begins in its 4 seconds, and nothing when no picture does. */
const copyPartFile = (part: number): string => `${part}.mkv`

/**
 * Copies a stretch of a recording into parts of 4 seconds that every page can read: H.264 in normal colours, turned upright.
 * Every picture keeps its own time in the recording, so a changing frame rate stays as it is. A part is there only when it is
 * whole, and is told then.
 */
export async function writeCopy(job: CopyJob, tools: Tools, signal: AbortSignal, onPart: (part: number) => void): Promise<void> {
  const making = join(job.folder, MAKING_FOLDER)
  // What a run left behind that was killed.
  await rm(making, { recursive: true, force: true })
  await mkdir(making, { recursive: true })
  const made = new Set<number>()
  const keep = async (part: number) => {
    // On a full disk ffmpeg names a part as written that lacks its end.
    await requireRoom(making)
    await renameClosed(join(making, copyPartFile(part)), join(job.folder, copyPartFile(part)))
    made.add(part)
    onPart(part)
  }
  try {
    await encode(job, join(making, "%d.mkv"), tools, signal, keep)
    // A screen recording can show one picture for longer than a part.
    for (let part = job.fromPart; part < job.untilPart; part += 1) {
      if (made.has(part)) continue
      await writeFile(join(job.folder, copyPartFile(part)), "")
      onPart(part)
    }
  } finally {
    await rm(making, { recursive: true, force: true })
  }
}

/** ffmpeg tells of a part once all of it is written, and closes the file a moment later. Until then Windows doesn't rename it. */
async function renameClosed(from: string, to: string): Promise<void> {
  const end = performance.now() + CLOSED_WITHIN_MS
  for (;;) {
    try {
      await rename(from, to)
      return
    } catch (error) {
      if (!(error instanceof Error && "code" in error && (error.code === "EBUSY" || error.code === "EPERM")) || performance.now() > end) throw error
      await setTimeout(LOOK_AGAIN_MS)
    }
  }
}

async function encode(job: CopyJob, files: string, tools: Tools, signal: AbortSignal, keep: (part: number) => Promise<void>): Promise<void> {
  const args = await argumentsFor(job, files, tools, signal)
  const program = new RunningProgram({ file: tools.ffmpeg, args, folder: tools.folder, givesWay: job.givesWay }, signal)
  let keeping = Promise.resolve()
  let line = ""
  program.output.on("data", (text: Buffer) => {
    const lines = (line + text.toString("utf8")).split("\n")
    line = lines.pop() ?? ""
    for (const said of lines) {
      const part = PART_FILE.exec(said)?.[1]
      if (part !== undefined) keeping = keeping.then(() => keep(Number(part)))
    }
    // It is waited for at the end. Until then a fault is nobody's.
    keeping.catch(() => undefined)
  })
  try {
    // What it says itself explains more than a part that couldn't be kept.
    await program.finish()
    await keeping
  } finally {
    await keeping.catch(() => undefined)
  }
}

async function argumentsFor({ path, kind, isHdr, fromPart, untilPart }: CopyJob, files: string, tools: Tools, signal: AbortSignal): Promise<string[]> {
  const { rows, encoder } = KINDS[kind]
  const fromS = fromPart * PART_S
  const colour = kind === "Hdr"
    ? "zscale=t=smpte2084:p=bt2020:m=bt2020nc:r=tv,format=yuv420p10le," + PQ
    : isHdr ? HDR_TO_NORMAL : "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p"
  // Pixels that aren't square are drawn out, and an encoder takes even numbers only. Small pictures get their colours faster.
  const filters = [`scale=w='trunc(iw*if(sar,sar,1)*${rows}/ih/2)*2':h='trunc(${rows}/2)*2'`, colour, "setsar=1"]
  // Whole pictures are counted from the first one that is copied, everything else in the recording's own time.
  // Matroska keeps times that begin in the middle of a recording. Without pictures that look ahead none is moved.
  return [
    "-v", "error", "-y", "-copyts", ...seekTo(fromS), "-t", String((untilPart - fromPart) * PART_S), ...opened(path),
    "-map", "0:V:0", "-fps_mode", "passthrough", "-vf", filters.join(","),
    "-c:v", kind === "Hdr" ? "libsvtav1" : "libx264", ...encoder, "-bf", "0",
    "-force_key_frames", `expr:gte(t,n_forced*${WHOLE_PICTURE_S})`, ...kind === "Hdr" ? HDR : NORMAL,
    ...kind === "Play" ? await soundsOf(path, tools, signal) : [],
    "-f", "segment", "-segment_format", "matroska", "-segment_time", String(PART_S), "-segment_start_number", String(fromPart),
    "-segment_list", "pipe:1", "-segment_list_type", "csv", files,
  ]
}

/**
 * The recording's sounds, for a page that can't read them itself, each under its number. Phones add one of a kind that only
 * their maker can read: it is left out.
 */
async function soundsOf(path: string, tools: Tools, signal: AbortSignal): Promise<string[]> {
  const args = ["-v", "error", "-print_format", "json", "-select_streams", "a", "-show_entries", "stream=codec_name", ...opened(path)]
  const { code, stdout, stderr } = await run({ file: tools.ffprobe, args, env: process.env, cwd: tools.folder, endsWithUs: true }, signal)
  if (code !== 0) throw new Error(`ffprobe couldn't read the sounds of a recording (${code}): ${stderr}`)
  const known = soundsSchema.parse(JSON.parse(stdout)).streams.flatMap(({ codec_name }, index) => codec_name === undefined ? [] : [index])
  return [...known.flatMap((index, place) => ["-map", `0:a:${index}`, `-metadata:s:a:${place}`, `title=${index}`]), "-c:a", "flac", "-ac", "2", "-ar", "48000"]
}
