import { AAC_VALUES } from "./adts.ts"
import { JOINED_SOUND } from "./export-kinds.ts"
import type { JobInput, SoundPlace } from "./jobs.ts"
import { SoundEnergy } from "./loudness-file.ts"
import { opened } from "./open-recording.ts"
import { runProgram } from "./run-program.ts"
import { RunningProgram } from "./running-program.ts"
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

/** Measure the decoded part in the same pass as its true peak. Exclude AAC's lead-in and padding, as the film does. */
export async function heardInPart({ file, isPcm, forJoin }: Pick<JobInput<"soundPart">, "file" | "isPcm" | "forJoin">, values: number, tools: Tools, signal: AbortSignal): Promise<{ energy: Float32Array, peakDb: number | null }> {
  // A joined film needs a lossless part on disk. Try its final codec here while the mix can still be corrected.
  const encoded = forJoin && await runProgram({
    file: tools.ffmpeg, folder: tools.folder,
    args: ["-v", "error", "-i", file, ...JOINED_SOUND[forJoin], "-f", forJoin === "Aac" ? "adts" : "opus", "pipe:1"],
  }, signal)
  const skip = !isPcm || forJoin === "Aac" ? AAC_VALUES : 0
  const trim = `atrim=start_sample=${skip}:end_sample=${skip + values}`
  const reader = new RunningProgram({
    file: tools.ffmpeg, folder: tools.folder,
    args: ["-hide_banner", "-nostats", "-i", encoded ? "pipe:0" : file, "-af", trim + ",ebur128=peak=true:framelog=quiet", "-f", "f32le", "pipe:1"],
  }, signal)
  const energy = new SoundEnergy()
  reader.output.on("data", (bytes: Buffer) => energy.hearBytes(bytes))
  try {
    if (encoded) await reader.give(encoded.output)
    await reader.finish()
    const peak = PEAK.exec(reader.report)?.[1]
    if (peak === undefined) throw new Error("ffmpeg didn't say how high a sound's peak is")
    return { energy: energy.values(), peakDb: peak === "-inf" ? null : Number(peak) }
  } finally {
    await reader.stop()
  }
}

/** @param input Names the file and the sound in it. @param filters What the sound goes through, with the measuring last. */
async function measured(input: readonly string[], filters: readonly string[], result: RegExp, tools: Tools, signal: AbortSignal): Promise<string> {
  const { log } = await runProgram({ file: tools.ffmpeg, args: ["-hide_banner", "-nostats", ...input, "-af", filters.join(","), "-f", "null", "-"], folder: tools.folder }, signal)
  const said = result.exec(log)?.[1]
  if (said === undefined) throw new Error("ffmpeg didn't say how loud a sound is")
  return said
}
