import { readdir } from "node:fs/promises"
import { join } from "node:path"

import { FILE_ENCODINGS, type Encoding } from "@workbench/contracts"

import { exactRate } from "./frame-rate.ts"
import type { JobInput, JobValue } from "./jobs.ts"
import { ProgramFailed, runProgram } from "./run-program.ts"
import { RunningProgram } from "./running-program.ts"
import type { Tools } from "./tools.ts"
import { Turns } from "./turns.ts"

type Joined = Exclude<Encoding, "Mp4">
type Job = JobInput<"check">
const PICTURES = 5
const PIXELS = 64 * 36
const COMPONENTS = 4
/** A GIF's one palette has to stand in for all colours. */
const GIF_ERROR = 12
/** A sound can begin or end with a partly used packet. */
const PACKET_S = 0.025

/** Checks all timestamps from the packet headers, then decodes samples from both sides of the join. */
export async function checkJoined(kind: Joined, job: Job, tools: Tools, signal: AbortSignal): Promise<JobValue<"check">> {
  const { seconds, pictures } = exactRate(job.frameRate)
  const step = seconds / pictures
  try {
    if (!await isInTime(kind, job, step, tools, signal)) return { isRight: false, places: [] }
    const turns = new Turns(2)
    const good = await Promise.all(job.places.map(place => turns.take(async () => {
      const { from, picture } = place
      if (from.kind !== "Stretch") return false
      const count = Math.min(PICTURES, place.count)
      const seen = await read(kind, job.video, picture, step, count, tools, signal)
      const wanted = await read(kind, from.file, undefined, step, count, tools, signal)
      if (seen.length !== count * PIXELS * COMPONENTS || seen.length !== wanted.length) return false
      if (kind !== "Gif") return seen.equals(wanted)
      return seen.reduce((sum, value, i) => sum + (i % COMPONENTS === 3 ? 0 : Math.abs(value - (wanted[i] ?? 0))), 0) <= GIF_ERROR * count * PIXELS * 3
    })))
    const places = good.flatMap((ok, index) => ok ? [] : [index])
    return places.length > 0 ? { isRight: false, places } : { isRight: true }
  } catch (error) {
    if (error instanceof ProgramFailed) return { isRight: false, places: [] }
    throw error
  }
}

/** Matroska has whole milliseconds. GIF has whole hundredths of a second. Image sequences have only their numbering. */
async function isInTime(kind: Joined, { video, frames }: Job, step: number, tools: Tools, signal: AbortSignal): Promise<boolean> {
  if (kind === "Pictures") {
    const names = new Set(await readdir(video))
    if (names.size !== frames) return false
    for (let n = 1; n <= frames; n++) if (!names.has(String(n).padStart(6, "0") + ".png")) return false
    return true
  }
  const tolerance = kind === "Gif" ? 0.0101 : 0.002
  const args = ["-v", "error", "-show_entries", "packet=stream_index,pts_time,duration_time", "-of", "csv=p=0", "-i", video]
  const probe = new RunningProgram({ file: tools.ffprobe, folder: tools.folder, args }, signal)
  try {
    let count = 0
    let end = 0
    let tail = ""
    for await (const bytes of probe.outputInPieces()) {
      const rows = (tail + bytes.toString("ascii")).split("\n")
      tail = rows.pop() ?? ""
      for (const row of rows) {
        const [index, time, duration] = row.split(",")
        if (index === "0") {
          if (!Number.isFinite(Number(time)) || Math.abs(Number(time) - count * step) > tolerance) return false
          count += 1
        } else if (index === "1") end = Math.max(end, Number(time) + Number(duration))
      }
    }
    await probe.ended
    return count === frames && (FILE_ENCODINGS[kind].sound ? Math.abs(end - frames * step) <= PACKET_S : end === 0)
  } finally {
    await probe.stop()
  }
}

/** A stretch is opened at its first picture. A GIF must be read from its beginning, through all the updates of the canvas. */
async function read(kind: Joined, path: string, picture: number | undefined, step: number, count: number, tools: Tools, signal: AbortSignal): Promise<Buffer> {
  const sequence = kind === "Pictures" && picture !== undefined
  const target = sequence ? join(path, "%06d.png") : path
  const offset = picture && !sequence && kind !== "Gif" ? ["-ss", String((picture - 0.5) * step)] : []
  const trim = picture && kind === "Gif" ? "trim=start_frame=" + picture + "," : ""
  const args = [
    "-v", "error", ...offset, ...sequence ? ["-start_number", String((picture ?? 0) + 1)] : [],
    ...kind === "WebM" ? ["-c:v", "libvpx-vp9"] : [],
    "-i", target, "-map", "0:v:0", "-vf", trim + "scale=64:36", "-frames:v", String(count), "-fps_mode", "passthrough",
    "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
  ]
  const { output } = await runProgram({ file: tools.ffmpeg, folder: tools.folder, args }, signal)
  return output
}
