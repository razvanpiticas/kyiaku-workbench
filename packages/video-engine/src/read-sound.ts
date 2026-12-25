import { stat } from "node:fs/promises"

import { z } from "zod"

import { fingerprintOf } from "./fingerprint.ts"
import type { SoundFacts } from "./jobs.ts"
import { opened } from "./open-recording.ts"
import { ProgramFailed, runProgram } from "./run-program.ts"
import type { Tools } from "./tools.ts"
import { UnusableFile } from "./unusable-file.ts"

const US_PER_MS = 1000
/** How far ffmpeg has got, as it says again and again. */
const HEARD_UNTIL = /^out_time_us=(\d+)$/gm

const probeSchema = z.object({ streams: z.array(z.object({ tags: z.object({ title: z.string().optional() }).optional() })) })

/** Reads what a song or a short sound is, without changing it. Throws `UnusableFile` for one that can't be heard. */
export async function readSound(path: string, tools: Tools, signal: AbortSignal): Promise<SoundFacts> {
  const [{ size }, fingerprint] = await Promise.all([stat(path), fingerprintOf(path)])
  try {
    const tracks = await soundTracksOf(path, tools, signal)
    const lengthMs = await lengthOf(path, tools, signal)
    if (lengthMs <= 0) throw new UnusableFile("CantBeRead", "Nothing can be heard in the file")
    return { fingerprint, sizeBytes: size, lengthMs, soundTracks: tracks }
  } catch (error) {
    if (error instanceof ProgramFailed) throw new UnusableFile("CantBeRead", error.message)
    throw error
  }
}

async function soundTracksOf(path: string, tools: Tools, signal: AbortSignal): Promise<SoundFacts["soundTracks"]> {
  const { output } = await runProgram({
    file: tools.ffprobe, folder: tools.folder,
    args: ["-v", "error", "-print_format", "json", "-select_streams", "a", "-show_entries", "stream=index:stream_tags=title", ...opened(path, "Sound")],
  }, signal)
  return probeSchema.parse(JSON.parse(output.toString("utf8"))).streams.map(({ tags }, index) => ({ index, name: tags?.title?.trim() || null }))
}

/** How long its first sound really is. A file that was cut off still claims the whole length, so all of it is read. */
async function lengthOf(path: string, tools: Tools, signal: AbortSignal): Promise<number> {
  const { output } = await runProgram({
    file: tools.ffmpeg, folder: tools.folder,
    args: ["-v", "error", "-nostats", "-progress", "pipe:1", ...opened(path, "Sound"), "-map", "0:a:0", "-f", "null", "-"],
  }, signal)
  const last = [...output.toString("utf8").matchAll(HEARD_UNTIL)].at(-1)?.[1]
  return last === undefined ? 0 : Math.floor(Number(last) / US_PER_MS)
}
