import type { JobInput } from "./jobs.ts"
import { CHANNELS, RATE, SoundLane, VALUES_PER_MS } from "./sound-lanes.ts"
import { lanesOf, lift, Limiter, LIMITER_DELAY, SoundMix, type MixOrder, type Sides } from "./sound-mix.ts"
import type { FilmSound } from "./sound-passes.ts"
import type { Tools } from "./tools.ts"

/** The film's sound is mixed in pieces of this many values. */
const PIECE_VALUES = RATE

/** A piece of a film's time, in values: from the first one up to the second one. */
interface FilmWindow extends MixOrder {
  readonly sounds: readonly FilmSound[]
  readonly from: number
  readonly until: number
  readonly partFromMs?: number | undefined
}

/**
 * Mixes what is heard in a piece of a film, and hands it over bit by bit: both sides in turn. Where nothing is heard it gives
 * silence, which every player expects.
 *
 * @param loudness Null when the sounds are only put together, as for a page from before they were made equally loud.
 * @param take Gets the next values, once it has taken those before.
 */
export async function makeSound({ sounds, from, until, partFromMs = 0, ...order }: FilmWindow, loudness: JobInput<"soundPart">["loudness"], tools: Tools, signal: AbortSignal, take: (values: Float32Array) => Promise<void>): Promise<void> {
  const lanes = lanesOf(sounds).map(lane => new SoundLane(lane, tools, signal))
  const limiter = loudness && { ...loudness, holds: new Limiter() }
  // What the limiter gives is later than what it took, so it is asked for that much more and its beginning is left out.
  const effects = new SoundMix(sounds, order, Math.round(partFromMs * VALUES_PER_MS))
  const late = effects.delay + (limiter ? LIMITER_DELAY : 0)
  let taken: Promise<void> = Promise.resolve()
  try {
    // All of them read at once, so nobody waits for one after the other.
    for (const lane of lanes) lane.begin()
    for (let at = from; at < until + late; at += PIECE_VALUES) {
      const length = Math.min(PIECE_VALUES, until + late - at)
      const mix: Sides = { left: new Float32Array(length), right: new Float32Array(length) }
      for (const lane of lanes) await lane.addTo(mix, at, effects)
      effects.finish(mix, at)
      if (limiter) {
        lift(mix, limiter.liftDb)
        limiter.holds.take(mix.left, mix.right)
        lift(mix, -limiter.turnedDownDb)
      }
      await taken
      // The next ones are mixed while these are taken.
      const without = Math.max(0, from + late - at)
      if (without >= length) continue
      taken = take(inTurn(mix, without))
      taken.catch(() => undefined)
    }
    await taken
  } finally {
    await Promise.all(lanes.map(lane => lane.close()))
  }
}

/** The values of both sides in turn, as ffmpeg takes them, without the first ones. */
function inTurn({ left, right }: Sides, without: number): Float32Array {
  const both = new Float32Array((left.length - without) * CHANNELS)
  for (let value = without; value < left.length; value += 1) {
    both[(value - without) * CHANNELS] = left[value] ?? 0
    both[(value - without) * CHANNELS + 1] = right[value] ?? 0
  }
  return both
}
