import type { SoundPlace } from "./jobs.ts"
import { opened } from "./open-recording.ts"
import { runProgram } from "./run-program.ts"
import { readingOf } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"

/** `ebur128` says this of a sound in which nothing is heard. */
const SILENT_LUFS = -70
const LOUDNESS = /^\s*I:\s*(-?[\d.]+) LUFS$/m
const PEAK = /^\s*Peak:\s*(-?[\d.]+|-inf) dBFS$/m

/** How loud all of one sound is, as it is heard on both sides. Null for one in which nothing is heard. */
export async function lufsOf(sound: SoundPlace, tools: Tools, signal: AbortSignal): Promise<number | null> {
  const reading = await readingOf(sound, tools, signal)
  if (!reading) return null
  const said = await measured([...opened(sound.path, sound.kind), "-map", `0:a:${sound.track}`], [reading.stereo, "ebur128=framelog=quiet"], LOUDNESS, tools, signal)
  const lufs = Number(said)
  return lufs <= SILENT_LUFS ? null : lufs
}

/** How high the highest point of a file is that the engine wrote, also between two of its values. Null when nothing is heard in it. */
export async function peakOf(file: string, tools: Tools, signal: AbortSignal): Promise<number | null> {
  const said = await measured(["-i", file], ["ebur128=peak=true:framelog=quiet"], PEAK, tools, signal)
  return said === "-inf" ? null : Number(said)
}

/** @param input Names the file and the sound in it. @param filters What the sound goes through, with the measuring last. */
async function measured(input: readonly string[], filters: readonly string[], result: RegExp, tools: Tools, signal: AbortSignal): Promise<string> {
  const { log } = await runProgram({ file: tools.ffmpeg, args: ["-hide_banner", "-nostats", ...input, "-af", filters.join(","), "-f", "null", "-"], folder: tools.folder }, signal)
  const said = result.exec(log)?.[1]
  if (said === undefined) throw new Error("ffmpeg didn't say how loud a sound is")
  return said
}
