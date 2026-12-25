import type { JobInput } from "./jobs.ts"
import { RunningProgram } from "./running-program.ts"
import { RATE, SoundLane } from "./sound-lanes.ts"
import { lanesOf, lift, Limiter, LIMITER_DELAY, type Sides } from "./sound-mix.ts"
import { fadesOf, type FilmSound } from "./sound-passes.ts"
import type { Tools } from "./tools.ts"

const VALUES_PER_MS = RATE / 1000
const CHANNELS = 2
/** The film's sound is mixed in pieces of this many values. */
const PIECE_VALUES = RATE
const BITS_PER_SECOND = "192k"

export type SoundJob = Pick<JobInput<"finish">, "sound" | "lengthMs">

/** How loud the film gets. It is first made louder, then its peaks are held, and at last all of it is turned down a little. */
export interface Loudness {
  readonly liftDb: number
  readonly turnedDownDb: number
}

/**
 * Writes the whole sound of a film in one go. A film in which nothing is heard gets silence, which every player expects.
 *
 * @param loudness Null when the sounds are only put together, as for a page from before they were made equally loud.
 */
export async function makeSound({ sound, lengthMs }: SoundJob, loudness: Loudness | null, file: string, tools: Tools, signal: AbortSignal, onShare: (share: number) => void): Promise<void> {
  const total = Math.round(lengthMs * VALUES_PER_MS)
  const lanes = lanesOf(sound.map(placed)).map(lane => new SoundLane(lane, tools, signal))
  const limiter = loudness && { ...loudness, holds: new Limiter() }
  // What the limiter gives is later than what it took, so it is asked for that much more and its beginning is left out.
  const late = limiter ? LIMITER_DELAY : 0
  const encoder = new RunningProgram({
    file: tools.ffmpeg, folder: tools.folder,
    args: ["-v", "error", "-y", "-f", "f32le", "-ar", String(RATE), "-ac", String(CHANNELS), "-i", "pipe:0", "-c:a", "aac", "-b:a", BITS_PER_SECOND, file],
  }, signal)
  try {
    for (let at = 0; at < total + late; at += PIECE_VALUES) {
      const length = Math.min(PIECE_VALUES, total + late - at)
      const mix: Sides = { left: new Float32Array(length), right: new Float32Array(length) }
      for (const lane of lanes) await lane.addTo(mix, at)
      if (limiter) {
        lift(mix, limiter.liftDb)
        limiter.holds.take(mix.left, mix.right)
        lift(mix, -limiter.turnedDownDb)
      }
      await encoder.give(inTurn(mix, at === 0 ? late : 0))
      onShare((at + length) / (total + late))
    }
    await encoder.finish()
  } finally {
    await Promise.all([encoder.stop(), ...lanes.map(lane => lane.close())])
  }
}

function placed({ startMs, endMs, atMs, clockPpm = 0, lines, ...file }: SoundJob["sound"][number]): FilmSound {
  const toMs = atMs + endMs - startMs
  return { ...file, fromMs: atMs, toMs, fileFromMs: startMs, clockPpm, lines: lines ?? [fadesOf(atMs, toMs)] }
}

/** The values of both sides in turn, as ffmpeg takes them, without the first ones. */
function inTurn({ left, right }: Sides, without: number): Uint8Array {
  const both = new Float32Array((left.length - without) * CHANNELS)
  for (let value = without; value < left.length; value += 1) {
    both[(value - without) * CHANNELS] = left[value] ?? 0
    both[(value - without) * CHANNELS + 1] = right[value] ?? 0
  }
  return new Uint8Array(both.buffer)
}
