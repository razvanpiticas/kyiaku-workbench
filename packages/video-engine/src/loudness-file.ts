/** The loudness of a sound, as BS.1770 weighs it: https://www.itu.int/rec/R-REC-BS.1770 */

/** The filters are given for this rate. */
const RATE = 48_000
const CHANNELS = 2
/** One value stands for this much of a sound. */
export const ENERGY_MS = 100
const FRAMES_FOR_A_VALUE = RATE * ENERGY_MS / 1000
/** Loudness is measured over 400 ms, begun anew every 100 ms. */
const VALUES_FOR_A_BLOCK = 4
/** What a sound at 0 LUFS is over its energy. */
const OFFSET_DB = -0.691
/** What is under this is silence. */
const SILENT_LUFS = -70
/** What is so much quieter than the rest isn't counted, or every pause would make a film louder. */
const QUIET_PART_DB = -10

/** How much of the last values that came in and that went out goes into the next one: [now, before, last, out before, out last]. */
type FilterShares = readonly [number, number, number, number, number]
/** A head stands between the ears, which lifts what is high. Deep sounds are heard softer than they are. */
const HEAD: FilterShares = [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585]
const DEEP: FilterShares = [1, -2, 1, -1.99004745483398, 0.99007225036621]

/** A filter of the second order. */
class Filter {
  readonly #now: number
  readonly #before: number
  readonly #last: number
  readonly #outBefore: number
  readonly #outLast: number
  #one = 0
  #two = 0

  constructor(shares: FilterShares) {
    [this.#now, this.#before, this.#last, this.#outBefore, this.#outLast] = shares
  }

  next(value: number): number {
    const filtered = this.#now * value + this.#one
    this.#one = this.#before * value - this.#outBefore * filtered + this.#two
    this.#two = this.#last * value - this.#outLast * filtered
    return filtered
  }
}

/** One channel as an ear hears it. */
class Ear {
  readonly #head = new Filter(HEAD)
  readonly #deep = new Filter(DEEP)

  energyOf(value: number): number {
    const heard = this.#deep.next(this.#head.next(value))
    return heard * heard
  }
}

/** Hears a sound of two channels piece by piece and keeps its energy, one value for each 100 ms, both sides added. */
export class SoundEnergy {
  readonly #left = new Ear()
  readonly #right = new Ear()
  readonly #values: number[] = []
  #sum = 0
  #heard = 0

  /** @param sound The channels' values in turn. A piece ends with a whole pair. */
  hear(sound: Float32Array): void {
    for (let at = 0; at < sound.length; at += CHANNELS) {
      this.#sum += this.#left.energyOf(sound[at] ?? 0) + this.#right.energyOf(sound[at + 1] ?? 0)
      this.#heard += 1
      if (this.#heard === FRAMES_FOR_A_VALUE) this.#keep()
    }
  }

  /** The end of a sound that fills no whole 100 ms counts as if silence followed. */
  values(): Float32Array {
    if (this.#heard > 0) this.#keep()
    return Float32Array.from(this.#values)
  }

  #keep(): void {
    this.#values.push(this.#sum / FRAMES_FOR_A_VALUE)
    this.#sum = 0
    this.#heard = 0
  }
}

/** How loud a whole sound is in LUFS, from its energy per 100 ms. Null for one in which nothing is heard. */
export function integratedLoudness(energy: Float32Array): number | null {
  const blocks: number[] = []
  for (let at = 0; at + VALUES_FOR_A_BLOCK <= energy.length; at += 1) blocks.push(meanOf(energy.subarray(at, at + VALUES_FOR_A_BLOCK)))
  const heard = blocks.filter(block => loudnessOf(block) > SILENT_LUFS)
  if (heard.length === 0) return null
  const quiet = loudnessOf(meanOf(heard)) + QUIET_PART_DB
  return loudnessOf(meanOf(heard.filter(block => loudnessOf(block) > quiet)))
}

const loudnessOf = (energy: number): number => OFFSET_DB + 10 * Math.log10(energy)
const meanOf = (values: ArrayLike<number>): number => Array.from(values).reduce((sum, value) => sum + value, 0) / values.length
