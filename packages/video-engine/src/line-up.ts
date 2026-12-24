import { setImmediate } from "node:timers/promises"

import { Fourier } from "./fourier.ts"

/** Samples a second of the sounds that are compared: one channel, with silence where a file has no sound. */
export const LINE_UP_RATE = 8_000

/** Where a camera file stands beside a recording. Its moment is `(t - startsLaterMs) * (1 + clockPpm / 1,000,000)`. */
export type LineUp =
  | { readonly isLinedUp: true, readonly startsLaterMs: number, readonly clockPpm: number }
  | { readonly isLinedUp: false }

/** Where a moment of one sound stands in another: at `from + speed * t`, in seconds. */
interface Line {
  readonly from: number
  readonly speed: number
}

/** The same moment in both sounds, in seconds. */
interface Match {
  readonly at: number
  readonly inOther: number
}

/** Clocks of real cameras differ by less. */
const LARGEST_CLOCK_ERROR = 500 / 1_000_000
/** What is found counts when at least this share of it lies on one line. */
const NEEDED_SHARE = 0.6

const ENERGY_S = 0.01
const ENERGY_SAMPLES = LINE_UP_RATE * ENERGY_S
/** One step of a sample. It keeps the logarithm of silence finite. */
const SMALLEST_ENERGY = 1
/** Loudness is measured against the mean of this many values around it, so another microphone or a louder room doesn't count. */
const MEAN_VALUES = 1 / ENERGY_S

const ROUGH = { windows: 12, needed: 3, windowS: 60, largestPart: 3, toleranceS: 0.03 }
const FINE = { places: 40, needed: 5, samples: 32_768, searchedS: 20, shiftS: 0.06, toleranceS: 0.005, overMedian: 10 }
const FINE_S = FINE.samples / LINE_UP_RATE

const NOT_LINED_UP: LineUp = { isLinedUp: false }

/**
 * Finds the camera's place by what both files heard: roughly by how the loudness goes up and down, then to a part of a
 * millisecond by the sound itself. Two files without a common sound are not lined up.
 */
export async function lineUp({ recording, camera }: { readonly recording: Int16Array, readonly camera: Int16Array }, signal: AbortSignal): Promise<LineUp> {
  // The shorter one is searched in the longer one, so that a camera that ran for only a part of the recording is found too.
  const isCameraShorter = camera.length < recording.length
  const [short, long] = isCameraShorter ? [camera, recording] : [recording, camera]
  const energies = energiesOf(short)
  const rough = await roughLine(loudnessOf(energies), loudnessOf(energiesOf(long)), signal)
  const line = rough && fineLine(await finePlaces({ short, long, energies, rough }, signal))
  if (!line) return NOT_LINED_UP
  const toCamera = isCameraShorter ? turned(line) : line
  return { isLinedUp: true, startsLaterMs: Math.round(turned(toCamera).from * 1000), clockPpm: (toCamera.speed - 1) * 1_000_000 }
}

/** The energy of every 10 ms. The steps between samples count, not the samples, so a hum says little. */
function energiesOf(sound: Int16Array): Float64Array {
  const energies = new Float64Array(Math.floor(sound.length / ENERGY_SAMPLES))
  for (let at = 1; at < energies.length * ENERGY_SAMPLES; at += 1) {
    const place = Math.floor(at / ENERGY_SAMPLES)
    energies[place] = (energies[place] ?? 0) + ((sound[at] ?? 0) - (sound[at - 1] ?? 0)) ** 2 / ENERGY_SAMPLES
  }
  return energies
}

function loudnessOf(energies: Float64Array): Float64Array {
  const loudness = energies.map(energy => Math.log(energy + SMALLEST_ENERGY))
  const sums = sumsOf(loudness)
  return loudness.map((value, at) => {
    const from = Math.max(0, at - MEAN_VALUES / 2)
    const until = Math.min(loudness.length, at + MEAN_VALUES / 2)
    return value - between(sums, from, until) / (until - from)
  })
}

/** The line on which most windows of the shorter sound find their place in the longer one. */
async function roughLine(short: Float64Array, long: Float64Array, signal: AbortSignal): Promise<Line | null> {
  const length = Math.floor(Math.min(ROUGH.windowS / ENERGY_S, short.length / ROUGH.largestPart))
  if (length === 0) return null
  const fourier = new Fourier(2 ** Math.ceil(Math.log2(long.length + length)))
  const energy = sumsOf(long.map(value => value ** 2))
  const matches: Match[] = []
  for (let window = 0; window < ROUGH.windows; window += 1) {
    await othersFirst(signal)
    const from = Math.round(window * (short.length - length) / (ROUGH.windows - 1))
    const alike = fourier.correlate(short.subarray(from, from + length), long, false)
    let best = 0
    let place = -1
    for (let at = 0; at <= long.length - length; at += 1) {
      const loud = between(energy, at, at + length)
      const share = loud > 0 ? (alike[at] ?? 0) / Math.sqrt(loud) : 0
      if (share <= best) continue
      best = share
      place = at
    }
    if (place >= 0) matches.push({ at: from * ENERGY_S, inOther: place * ENERGY_S })
  }
  const lines = pairsOf(matches).map(([one, other]) => through(one, other)).filter(isClock)
  const held = lines.map(line => ({ line, offs: matches.map(match => offBy(line, match)).filter(off => off <= ROUGH.toleranceS) }))
  const [most] = held.sort((one, other) => other.offs.length - one.offs.length || sum(one.offs) - sum(other.offs))
  return most && most.offs.length >= Math.max(ROUGH.needed, NEEDED_SHARE * ROUGH.windows) ? most.line : null
}

interface FineSearch {
  readonly short: Int16Array
  readonly long: Int16Array
  /** Of the shorter sound. */
  readonly energies: Float64Array
  readonly rough: Line
}

/** Compares both sounds themselves near the rough line, at loud places all over what they have in common. */
async function finePlaces({ short, long, energies, rough }: FineSearch, signal: AbortSignal): Promise<Match[]> {
  const back = turned(rough)
  const fromS = Math.max(0, back.from)
  const commonS = Math.min(short.length / LINE_UP_RATE, back.from + back.speed * long.length / LINE_UP_RATE) - fromS
  const places = Math.min(FINE.places, Math.floor(commonS / FINE_S))
  const fourier = new Fourier(FINE.samples)
  const sums = sumsOf(energies)
  const matches: Match[] = []
  for (let place = 0; place < places; place += 1) {
    await othersFirst(signal)
    const partS = commonS / places
    const searchedS = Math.min(FINE.searchedS, partS)
    const at = loudest(sums, fromS + place * partS + (partS - searchedS) / 2, searchedS)
    const inOther = Math.round((rough.from + rough.speed * at / LINE_UP_RATE) * LINE_UP_RATE)
    const shift = shiftOf(fourier.correlate(faded(short, at), faded(long, inOther), true))
    // The pieces fade in and out, so their middle says how far they are apart.
    const middle = at + FINE.samples / 2
    if (shift !== null) matches.push({ at: middle / LINE_UP_RATE, inOther: (middle - at + inOther + shift) / LINE_UP_RATE })
  }
  return matches
}

/** The first sample of the loudest piece within a stretch. */
function loudest(sums: Float64Array, fromS: number, lengthS: number): number {
  const length = Math.floor(FINE_S / ENERGY_S)
  const first = Math.ceil(fromS / ENERGY_S)
  let best = first
  for (let at = first; at + length <= (fromS + lengthS) / ENERGY_S; at += 1) {
    if (between(sums, at, at + length) > between(sums, best, best + length)) best = at
  }
  return best * ENERGY_SAMPLES
}

/** A piece of a sound, soft at both ends. Before and after the sound it is silent. */
function faded(sound: Int16Array, from: number): Float64Array {
  return Float64Array.from({ length: FINE.samples }, (_, at) => (sound[from + at] ?? 0) * Math.sin(Math.PI * at / FINE.samples) ** 2)
}

/** How many samples later the other sound is, also between two samples. Null when no shift stands out: by chance the top is 4 to 9 times the median. */
function shiftOf(alike: Float64Array): number | null {
  const largest = FINE.shiftS * LINE_UP_RATE
  // A microphone can turn a sound upside down, so a low value counts like a high one.
  const values = Float64Array.from({ length: 2 * largest + 1 }, (_, at) => Math.abs(alike[(at - largest + alike.length) % alike.length] ?? 0))
  const top = values.indexOf(Math.max(...values))
  const [before = 0, value = 0, after = 0] = values.subarray(top - 1, top + 2)
  if (top === 0 || top === 2 * largest || value < FINE.overMedian * median(values)) return null
  return top - largest + (before - after) / (2 * (before - 2 * value + after))
}

/** The straight line through the places, without those that lie beside it. */
function fineLine(matches: readonly Match[]): Line | null {
  if (matches.length < FINE.needed) return null
  const speed = median(pairsOf(matches).map(([one, other]) => through(one, other).speed))
  const middle = { from: median(matches.map(({ at, inOther }) => inOther - speed * at)), speed }
  const near = matches.filter(match => offBy(middle, match) <= FINE.toleranceS)
  if (near.length < Math.max(FINE.needed, NEEDED_SHARE * matches.length)) return null
  const line = leastSquares(near)
  return isClock(line) ? line : null
}

function leastSquares(matches: readonly Match[]): Line {
  const at = sum(matches.map(match => match.at)) / matches.length
  const inOther = sum(matches.map(match => match.inOther)) / matches.length
  const speed = sum(matches.map(match => (match.at - at) * (match.inOther - inOther))) / sum(matches.map(match => (match.at - at) ** 2))
  return { from: inOther - speed * at, speed }
}

function through(one: Match, other: Match): Line {
  const speed = (other.inOther - one.inOther) / (other.at - one.at)
  return { from: one.inOther - speed * one.at, speed }
}

/** The same line, read from the other sound. */
function turned({ from, speed }: Line): Line {
  return { from: -from / speed, speed: 1 / speed }
}

function isClock({ speed }: Line): boolean {
  return Math.abs(speed - 1) <= LARGEST_CLOCK_ERROR
}

function offBy({ from, speed }: Line, { at, inOther }: Match): number {
  return Math.abs(inOther - from - speed * at)
}

function pairsOf(matches: readonly Match[]): [Match, Match][] {
  return matches.flatMap((one, at) => matches.slice(at + 1).map((other): [Match, Match] => [one, other]))
}

/** The sum of all values before each place, and of all of them at the end. */
function sumsOf(values: Float64Array): Float64Array {
  const sums = new Float64Array(values.length + 1)
  for (let at = 0; at < values.length; at += 1) sums[at + 1] = (sums[at] ?? 0) + (values[at] ?? 0)
  return sums
}

function between(sums: Float64Array, from: number, until: number): number {
  return (sums[until] ?? 0) - (sums[from] ?? 0)
}

function sum(values: readonly number[]): number {
  return values.reduce((all, value) => all + value, 0)
}

function median(values: ArrayLike<number>): number {
  const sorted = Float64Array.from(values).sort()
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

/** Lets the engine's other jobs go on, and ends here when this one was stopped. */
async function othersFirst(signal: AbortSignal): Promise<void> {
  await setImmediate()
  signal.throwIfAborted()
}
