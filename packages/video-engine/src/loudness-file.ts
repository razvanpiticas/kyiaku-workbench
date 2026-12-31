import { writeFile } from "node:fs/promises"

import type { JobInput } from "./jobs.ts"
import { decode, whole } from "./sound-levels.ts"
import { atItsTime, readingOf } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"

/** The filters are given for this rate. */
const RATE = 48_000
const CHANNELS = 2
const PAIR_BYTES = CHANNELS * Float32Array.BYTES_PER_ELEMENT
/** One value stands for this much of a sound. */
export const ENERGY_MS = 100
const FRAMES_FOR_A_VALUE = RATE * ENERGY_MS / 1000
/**
 * Writes how loud one sound of a file is, as BS.1770 weighs it (https://www.itu.int/rec/R-REC-BS.1770), one value for each 100 ms
 * of the file's own time. Nothing is written into the file of a sound that can't be read.
 */
export async function writeLoudness({ file, ...sound }: JobInput<"loudness">, tools: Tools, signal: AbortSignal): Promise<void> {
  const energy = new SoundEnergy()
  const reading = await readingOf(sound, tools, signal)
  if (reading) {
    await decode(sound, ["-map", `0:a:${sound.track}`, "-af", `${reading.stereo},aresample=${RATE}:${atItsTime(sound.kind)}`, "-f", "f32le", "pipe:1"], bytes => {
      energy.hearBytes(bytes)
    }, tools, signal)
  }
  await whole([file], ([part]) => writeFile(part, new Uint8Array(energy.values().buffer)))
}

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
  #rest: Buffer = Buffer.alloc(0)
  #sum = 0
  #heard = 0

  /** A pipe can split a pair at any byte, even in the middle of one channel's value. */
  hearBytes(bytes: Buffer): void {
    const all = this.#rest.length ? Buffer.concat([this.#rest, bytes]) : bytes
    const pairs = all.length - all.length % PAIR_BYTES
    this.hear(new Float32Array(Uint8Array.from(all.subarray(0, pairs)).buffer))
    this.#rest = all.subarray(pairs)
  }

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
