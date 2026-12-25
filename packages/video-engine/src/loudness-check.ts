import { makeSound, type Loudness, type SoundJob } from "./film-sound.ts"
import type { JobInput, SoundPlace } from "./jobs.ts"
import { opened } from "./open-recording.ts"
import { runProgram } from "./run-program.ts"
import { readingOf } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"

type WantedLoudness = NonNullable<JobInput<"finish">["loudness"]>

/** What was reckoned from the files beforehand is nearly always right. If not, the sound is made again, at most this often. */
const MOST_AGAIN = 2
/** Nobody hears a difference of this much. */
const CLOSE_ENOUGH_DB = 0.5
/** Encoding moves a peak by about this much, up or down. */
const PEAK_MARGIN_DB = 0.1
/** What needs more than this is no speech, but the noise of a quiet room. */
const MOST_LIFT_DB = 30
/** `ebur128` says this of a sound in which nothing is heard. */
const SILENT_LUFS = -70
const LOUDNESS = /^\s*I:\s*(-?[\d.]+) LUFS$/m
const PEAK = /^\s*Peak:\s*(-?[\d.]+|-inf) dBFS$/m

/** Writes the sound of a film as loud as it should be, and measures the file itself. One in which nothing is heard stays silent. */
export async function makeLoudSound(job: SoundJob & { readonly loudness?: WantedLoudness | undefined }, file: string, tools: Tools, signal: AbortSignal, onShare: (share: number) => void): Promise<void> {
  const { loudness: wanted } = job
  let loudness: Loudness | undefined = wanted && { liftDb: wanted.liftDb, turnedDownDb: 0 }
  if (!wanted || !loudness) {
    await makeSound(job, null, file, tools, signal, onShare)
    return
  }
  let done = 0
  for (let again = MOST_AGAIN; loudness; again -= 1) {
    // Whether one more follows isn't known yet, so each takes half of what is left.
    const [before, part]: [number, number] = [done, again === 0 ? 1 - done : (1 - done) / 2]
    await makeSound(job, loudness, file, tools, signal, share => onShare(before + share * part))
    done += part
    loudness = again === 0 ? undefined : corrected(loudness, await measured(["-i", file], [], tools, signal), wanted)
  }
  onShare(1)
}

/** How loud all of one sound is, as it is heard on both sides. Null for one in which nothing is heard. */
export async function lufsOf(sound: SoundPlace, tools: Tools, signal: AbortSignal): Promise<number | null> {
  const reading = await readingOf(sound, tools, signal)
  if (!reading) return null
  const { lufs } = await measured([...opened(sound.path, sound.kind), "-map", `0:a:${sound.track}`], [reading.stereo], tools, signal)
  return lufs <= SILENT_LUFS ? null : lufs
}

/** What the next try does differently, or nothing when this one is right. A peak that is too high is turned down behind the limiter: more or less before it leaves the peak where it is. */
function corrected({ liftDb, turnedDownDb }: Loudness, { lufs, peakDb }: Awaited<ReturnType<typeof measured>>, wanted: WantedLoudness): Loudness | undefined {
  if (lufs <= SILENT_LUFS) return undefined
  const missingDb = wanted.lufs - lufs
  const next = {
    liftDb: Math.abs(missingDb) > CLOSE_ENOUGH_DB ? Math.min(Math.max(MOST_LIFT_DB, liftDb), liftDb + missingDb) : liftDb,
    turnedDownDb: peakDb > wanted.peakDb ? turnedDownDb + peakDb - wanted.peakDb + PEAK_MARGIN_DB : turnedDownDb,
  }
  return next.liftDb === liftDb && next.turnedDownDb === turnedDownDb ? undefined : next
}

/** @param input Names the file and the sound in it. @param filters What the sound goes through before. */
async function measured(input: readonly string[], filters: readonly string[], tools: Tools, signal: AbortSignal): Promise<{ readonly lufs: number, readonly peakDb: number }> {
  const args = ["-hide_banner", "-nostats", ...input, "-af", [...filters, "ebur128=peak=true:framelog=quiet"].join(","), "-f", "null", "-"]
  const { log } = await runProgram({ file: tools.ffmpeg, args, folder: tools.folder }, signal)
  const [loudness, peak] = [LOUDNESS.exec(log)?.[1], PEAK.exec(log)?.[1]]
  if (loudness === undefined || peak === undefined) throw new Error("ffmpeg didn't say how loud a sound is")
  return { lufs: Number(loudness), peakDb: peak === "-inf" ? -Infinity : Number(peak) }
}
