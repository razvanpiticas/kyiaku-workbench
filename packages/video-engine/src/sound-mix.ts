/**
 * How the sounds of a film become one. The page plays a film with this file and Workbench writes the finished video with it, so
 * both sound alike. It stands byte for byte the same in `benevox/src/clients/web/lib/editor/player/sound-mix.ts` and in
 * `kyiaku-workbench/packages/video-engine/src/sound-mix.ts`, with `sound-mix-v1.json` beside the test of each: whoever changes
 * one changes both. Its only dependency is the shared file of sound effects.
 */
import { bendAt, effectDelay, effectMemory, SoundEffects, SpeechBand, type SoundEffect } from "./sound-effects.ts"

/** What is played and written: two channels, this many values a second. */
const RATE = 48_000
const VALUES_PER_MS = RATE / 1000
const PARTS = 1_000_000
/** The highest value of a finished film: -1.5 dB. */
const HIGHEST = 0.841
/** So many values the limiter knows ahead: 5 ms. What it gives is this much later than what it took. */
export const LIMITER_DELAY = 240
/** After a peak the limiter comes back at this pace. */
const BACK_MS = 100
const BACK = 1 - Math.exp(-1 / (BACK_MS * VALUES_PER_MS))
/**
 * A file with another rate is heard through this many of its values to each side of a place, so that all up to 20 kHz stays as
 * it is and nothing else is heard in its place.
 */
const REACH = 32
/** How steeply the values further away count less: what must not be heard is 90 dB lower. */
const STEEPNESS = 9
/** What each value counts is worked out for this many places between two of them. */
const PLACES = 512

/** How loud a sound is over the film's time. A bend leads to the next point. Two at one moment are a jump. */
export type LoudnessLine = readonly (readonly [atMs: number, share: number, bend?: number])[]

/** Where a sound is heard in the film, and what of its file. */
export interface PlacedSound {
  readonly fromMs: number
  readonly toMs: number
  /** What the file plays when the sound begins. */
  readonly fileFromMs: number
  /** How many parts in a million the file's clock runs faster than the film's. */
  readonly clockPpm: number
  /** Every line counts, all multiplied. */
  readonly lines: readonly LoudnessLine[]
  readonly effects?: readonly SoundEffect[] | undefined
  readonly group?: string | undefined
  /** A long sound may be cut for a part. Its effects still begin at its own beginning. */
  readonly effectFromMs?: number | undefined
  /** This line turns down the middle notes alone. */
  readonly isOnlyWhereVoiceIs?: LoudnessLine | undefined
}

/** One row of values for each side. */
export interface Sides {
  readonly left: Float32Array
  readonly right: Float32Array
}

/** What was read of a file, at the file's own rate. Its first value is number `first` of the file. */
export interface FileValues extends Sides {
  readonly first: number
  readonly rate: number
}

/** Puts sounds that never overlap one after the other, so that one reader is enough for each lane. */
export const lanesOf = <Sound extends Pick<PlacedSound, "fromMs" | "toMs">>(sounds: readonly Sound[]): Sound[][] => {
  const lanes: Sound[][] = []
  for (const sound of [...sounds].sort((one, other) => one.fromMs - other.fromMs)) {
    const free = lanes.find(lane => (lane.at(-1)?.toMs ?? 0) <= sound.fromMs)
    if (free) free.push(sound)
    else lanes.push([sound])
  }
  return lanes
}

/** Which values of its file a sound needs for a stretch of the film: from the first one up to the second one. */
export const neededOf = (sound: PlacedSound, at: number, length: number, rate: number): [from: number, until: number] => {
  const { from, count } = heardIn(sound, at, length)
  const first = placeInFile(sound, from, rate)
  const { reach } = countsFor(rate)
  return count === 0 ? [Math.floor(first), Math.floor(first)] : [Math.floor(first) - reach + 1, Math.floor(placeInFile(sound, from + count - 1, rate)) + reach + 1]
}

/** Adds a sound to a stretch of the film that begins at its value `at`. Where the file has nothing it stays silent. */
export const addSound = (mix: Sides, at: number, sound: PlacedSound, heard: FileValues): void => {
  const { from, count } = heardIn(sound, at, mix.left.length)
  const shares = sharesOf(sound.lines, from, count)
  const start = placeInFile(sound, from, heard.rate) - heard.first
  const step = stepOf(sound, heard.rate)
  const isTakenAsItIs = step === 1 && Number.isInteger(start)
  const counts = countsFor(heard.rate)
  for (let value = 0; value < count; value += 1) {
    const inFile = start + value * step
    const [left, right] = isTakenAsItIs ? [heard.left[inFile] ?? 0, heard.right[inFile] ?? 0] : betweenValues(heard, inFile, counts)
    const place = from - at + value
    const share = shares[value] ?? 0
    mix.left[place] = (mix.left[place] ?? 0) + share * left
    mix.right[place] = (mix.right[place] ?? 0) + share * right
  }
}

/** What the group and the whole film do after each sound has been heard. */
export interface MixOrder {
  readonly groups?: Readonly<Record<string, { readonly share: number, readonly effects: readonly SoundEffect[] }>> | undefined
  readonly effects?: readonly SoundEffect[] | undefined
}

const silence = (length: number): Sides => ({ left: new Float32Array(length), right: new Float32Array(length) })

/** A chain which looks ahead must hear the other sounds beside it at that same time. */
class Together {
  readonly #past: Sides
  #at = 0

  constructor(length: number) {
    this.#past = silence(length)
  }

  add(mix: Sides, part: Sides, shares?: Float64Array, volume = 1): void {
    const length = this.#past.left.length
    for (let i = 0; i < mix.left.length; i += 1) {
      const share = (shares?.[i] ?? 1) * volume
      let left = (part.left[i] ?? 0) * share
      let right = (part.right[i] ?? 0) * share
      if (length) {
        const one = this.#past.left[this.#at] ?? 0
        const two = this.#past.right[this.#at] ?? 0
        this.#past.left[this.#at] = left
        this.#past.right[this.#at] = right
        this.#at = (this.#at + 1) % length
        left = one
        right = two
      }
      mix.left[i] = (mix.left[i] ?? 0) + left
      mix.right[i] = (mix.right[i] ?? 0) + right
    }
  }
}

interface Playing {
  effects: SoundEffects
  together: Together
  band: SpeechBand | null
  heard: FileValues | null
}

interface Group {
  share: number
  effects: SoundEffects
  together: Together
  values: Sides
}

/**
 * One mix, from wherever the listener began. Each lane calls add once per sound heard in the current piece. finish then
 * hears even the last echo of sounds the lanes have let go. All positions, delay and memory count pairs of values.
 */
export class SoundMix {
  readonly memory: number
  readonly delay: number
  readonly #videoFrom: number
  readonly #order: MixOrder
  readonly #soundDelay: number
  readonly #groupDelay: number
  readonly #playing = new Map<PlacedSound, Playing>()
  readonly #groups = new Map<string, Group>()
  #whole: SoundEffects | undefined

  constructor(sounds: readonly PlacedSound[], order: MixOrder = {}, videoFromValue = 0) {
    this.#order = order
    this.#videoFrom = videoFromValue
    const groups = Object.values(order.groups ?? {})
    this.#soundDelay = sounds.reduce((most, sound) => Math.max(most, effectDelay(sound.effects ?? [])), 0)
    this.#groupDelay = groups.reduce((most, group) => Math.max(most, effectDelay(group.effects)), 0)
    this.delay = this.#soundDelay + this.#groupDelay + effectDelay(order.effects ?? [])
    this.memory = effectMemory(order.effects ?? [])
      + groups.reduce((most, group) => Math.max(most, effectMemory(group.effects)), 0)
      + sounds.reduce((most, sound) => Math.max(most, effectMemory(sound.effects ?? []) + (sound.isOnlyWhereVoiceIs ? RATE / 2 : 0)), 0)
  }

  add(mix: Sides, at: number, sound: PlacedSound, heard: FileValues): void {
    if (!sound.effects?.length && !sound.group && !sound.isOnlyWhereVoiceIs && !this.#soundDelay && !this.#groupDelay) {
      addSound(mix, at, sound, heard)
      return
    }
    const playing = this.#playing.get(sound)
    if (playing) playing.heard = heard
    else {
      const effects = new SoundEffects(sound.effects ?? [], at - valueAtMs(sound.effectFromMs ?? sound.fromMs), this.#videoFrom + at)
      const groupDelay = this.#group(sound) ? 0 : this.#groupDelay
      this.#playing.set(sound, {
        effects, heard, together: new Together(this.#soundDelay - effects.delay + groupDelay),
        band: sound.isOnlyWhereVoiceIs ? new SpeechBand() : null,
      })
    }
  }

  finish(mix: Sides, at: number): void {
    const length = mix.left.length
    const groupAt = this.#videoFrom + at - this.#soundDelay
    for (const [sound, playing] of this.#playing) {
      const part = silence(length)
      if (playing.heard) addSound(part, at, { ...sound, lines: [] }, playing.heard)
      playing.heard = null
      playing.effects.process(part.left, part.right)
      const first = at - playing.effects.delay
      if (sound.isOnlyWhereVoiceIs) playing.band?.process(part.left, part.right, sharesOf([sound.isOnlyWhereVoiceIs], first, length))
      const target = this.#target(sound, groupAt, length)
      playing.together.add(target ?? mix, part, sharesOf(sound.lines, first, length))
      if (at + length >= valueAtMs(sound.toMs) + playing.effects.memory + this.#soundDelay + this.#groupDelay) this.#playing.delete(sound)
    }
    for (const group of this.#groups.values()) {
      if (group.values.left.length !== length) group.values = silence(length)
      const { left, right } = group.values
      group.effects.process(left, right)
      group.together.add(mix, group.values, undefined, group.share)
      left.fill(0)
      right.fill(0)
    }
    if (this.#order.effects?.length) {
      this.#whole ??= new SoundEffects(this.#order.effects, groupAt - this.#groupDelay)
      this.#whole.process(mix.left, mix.right)
    }
  }

  #group({ group }: PlacedSound) {
    const groups = this.#order.groups
    return group && groups && Object.hasOwn(groups, group) ? groups[group] : undefined
  }

  #target(sound: PlacedSound, at: number, length: number): Sides | undefined {
    const order = this.#group(sound)
    if (!order || !sound.group) return
    let group = this.#groups.get(sound.group)
    if (!group) {
      const effects = new SoundEffects(order.effects, at)
      group = { share: order.share, effects, values: silence(length), together: new Together(this.#groupDelay - effects.delay) }
      this.#groups.set(sound.group, group)
    } else if (group.values.left.length !== length) group.values = silence(length)
    return group.values
  }
}

/** Makes a stretch louder or quieter by so many decibels. */
export const lift = (mix: Sides, decibels: number): void => {
  const share = 10 ** (decibels / 20)
  for (const side of [mix.left, mix.right]) for (let value = 0; value < side.length; value += 1) side[value] = (side[value] ?? 0) * share
}

/**
 * Lets nothing through that is higher than -1.5 dB. It turns the sound down before a peak comes and back up after it, both sides
 * alike, so nothing is cut off and nothing moves between the sides.
 */
export class Limiter {
  readonly #left = new Float32Array(LIMITER_DELAY)
  readonly #right = new Float32Array(LIMITER_DELAY)
  /** The shares that may be the smallest one ahead, each larger than the one before it, with the number of its value. */
  readonly #ahead: { readonly value: number, readonly share: number }[] = []
  /** The last shares, whose mean is taken, so that no turn is sharp. */
  readonly #shares = new Float64Array(LIMITER_DELAY).fill(1)
  #sum = LIMITER_DELAY
  #share = 1
  #value = 0

  /** Takes the film's next values and puts the finished ones in their place, `LIMITER_DELAY` later. */
  take(left: Float32Array, right: Float32Array): void {
    for (let value = 0; value < left.length; value += 1) {
      const [toLeft, toRight] = [finite(left[value]), finite(right[value])]
      const place = this.#value % LIMITER_DELAY
      const share = this.#shareWith(Math.max(Math.abs(toLeft), Math.abs(toRight)), place)
      left[value] = (this.#left[place] ?? 0) * share
      right[value] = (this.#right[place] ?? 0) * share
      this.#left[place] = toLeft
      this.#right[place] = toRight
      this.#value += 1
    }
  }

  #shareWith(peak: number, place: number): number {
    const smallest = this.#smallestWith(peak > HIGHEST ? HIGHEST / peak : 1)
    this.#share = smallest < this.#share ? smallest : this.#share + (smallest - this.#share) * BACK
    this.#sum += this.#share - (this.#shares[place] ?? 0)
    this.#shares[place] = this.#share
    return this.#sum / LIMITER_DELAY
  }

  /** The smallest share of a value and of the 240 after it. */
  #smallestWith(share: number): number {
    while (this.#ahead.length > 0 && (this.#ahead.at(-1)?.share ?? 0) >= share) this.#ahead.pop()
    this.#ahead.push({ value: this.#value, share })
    if ((this.#ahead[0]?.value ?? 0) < this.#value - LIMITER_DELAY) this.#ahead.shift()
    return this.#ahead[0]?.share ?? share
  }
}

/** Damaged files hold values without an end, and one of them would silence the whole film after it. */
const finite = (value: number | undefined): number => value !== undefined && Number.isFinite(value) ? value : 0

const valueAtMs = (ms: number): number => Math.round(ms * VALUES_PER_MS)

/** The part of a stretch of the film in which a sound is heard. */
const heardIn = ({ fromMs, toMs }: PlacedSound, at: number, length: number): { readonly from: number, readonly count: number } => {
  const from = Math.max(at, valueAtMs(fromMs))
  return { from, count: Math.max(0, Math.min(at + length, valueAtMs(toMs)) - from) }
}

const stepOf = ({ clockPpm }: PlacedSound, rate: number): number => (1 + clockPpm / PARTS) * rate / RATE

/** Where in its file a sound stands at a value of the film. */
const placeInFile = (sound: PlacedSound, value: number, rate: number): number =>
  sound.fileFromMs * rate / 1000 + (value - valueAtMs(sound.fromMs)) * stepOf(sound, rate)

/** How much of a sound is heard at each value of a stretch: the product of its lines. */
const sharesOf = (lines: readonly LoudnessLine[], from: number, count: number): Float64Array => {
  const shares = new Float64Array(count).fill(1)
  for (const line of lines) {
    if (line.length === 0) throw new Error("A line of loudness has no point")
    let next = 0
    for (let value = 0; value < count;) {
      while (next < line.length && (line[next]?.[0] ?? 0) * VALUES_PER_MS <= from + value) next += 1
      const [before, after] = [line[next - 1], line[next]]
      const until = after ? Math.min(count, Math.ceil(after[0] * VALUES_PER_MS) - from) : count
      const rise = before && after ? (after[1] - before[1]) / ((after[0] - before[0]) * VALUES_PER_MS) : 0
      const share = before ? before[1] + rise * (from + value - before[0] * VALUES_PER_MS) : after?.[1] ?? 0
      if (before?.[2] && after) {
        const start = before[0] * VALUES_PER_MS
        const width = (after[0] - before[0]) * VALUES_PER_MS
        for (let place = value; place < until; place += 1) {
          const fraction = bendAt((from + place - start) / width, before[2])
          shares[place] = (shares[place] ?? 0) * (before[1] + (after[1] - before[1]) * fraction)
        }
      } else {
        for (let place = value; place < until; place += 1) shares[place] = (shares[place] ?? 0) * (share + rise * (place - value))
      }
      value = until
    }
  }
  return shares
}

/** How much the values around a place count for the sound there, `2 * reach` for each of the places between two values. */
interface Counts {
  /** So many values to each side. */
  readonly reach: number
  readonly shares: Float32Array
}

/** They take some milliseconds to work out, and a film's files have few different rates. */
const countsByRate = new Map<number, Counts>()

const countsFor = (rate: number): Counts => {
  const known = countsByRate.get(rate)
  if (known) return known
  // A file with more values than the film holds pitches that the film can't. They must go, or they are heard as others.
  const passed = Math.min(1, RATE / rate)
  const reach = Math.ceil(REACH / passed)
  const shares = Float32Array.from({ length: (PLACES + 1) * 2 * reach }, (_, at) => {
    const away = Math.abs(at % (2 * reach) - reach + 1 - Math.floor(at / (2 * reach)) / PLACES) * passed
    if (away === 0) return passed
    // A sinc that ends softly, by Kaiser's window.
    return away >= REACH ? 0 : passed * Math.sin(Math.PI * away) / (Math.PI * away) * besselOf(STEEPNESS * Math.sqrt(1 - (away / REACH) ** 2)) / besselOf(STEEPNESS)
  })
  const counts = { reach, shares }
  countsByRate.set(rate, counts)
  return counts
}

/** The modified Bessel function of order 0, by its series. */
const besselOf = (x: number): number => {
  let sum = 1
  for (let term = 1, turn = 1; term > sum * Number.EPSILON; turn += 1) {
    term *= (x / 2 / turn) ** 2
    sum += term
  }
  return sum
}

/** Both sides at a place between two values of a file. */
const betweenValues = ({ left, right }: Sides, at: number, { reach, shares }: Counts): [left: number, right: number] => {
  const first = Math.floor(at) - reach + 1
  const between = (at - Math.floor(at)) * PLACES
  const row = Math.floor(between) * 2 * reach
  const toNext = between - Math.floor(between)
  let leftHere = 0, rightHere = 0, leftNext = 0, rightNext = 0
  for (let value = 0; value < 2 * reach; value += 1) {
    const toLeft = left[first + value] ?? 0, toRight = right[first + value] ?? 0
    const here = shares[row + value] ?? 0, next = shares[row + 2 * reach + value] ?? 0
    leftHere += here * toLeft
    rightHere += here * toRight
    leftNext += next * toLeft
    rightNext += next * toRight
  }
  return [leftHere + (leftNext - leftHere) * toNext, rightHere + (rightNext - rightHere) * toNext]
}
