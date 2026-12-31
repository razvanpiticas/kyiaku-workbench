/**
 * The page and the file use the same effects, in the same order, at the same rate. Workbench and Benevox keep these
 * bytes and sound-effects-v1.json together. All times inside a processor count stereo pairs from the sound's beginning.
 */
const RATE = 48_000
const PER_MS = RATE / 1_000
const LOOK_AHEAD = 5 * PER_MS
const CHANGE_EVERY = 32
/** Echo and room memories end when the returning sound is sixty decibels down. */
const LAST = 0.001

export type SoundKind = "LowPass" | "HighPass" | "BandPass" | "LowShelf" | "HighShelf" | "Gain" | "Compressor"
  | "SoftLimiter" | "HardLimiter" | "Gate" | "Saturation" | "CoarseSound" | "Echo" | "Room" | "Chorus" | "Phaser" | "Pitch"
interface Point { readonly atMs: number, readonly value: number, readonly bend: number }
export type SoundValue = number | { readonly over: readonly Point[] }
export interface SoundEffect {
  readonly kind: SoundKind
  readonly values: Readonly<Record<string, SoundValue>>
}

const clamp = (x: number, low: number, high: number): number => Math.min(high, Math.max(low, x))
const gain = (db: number): number => 10 ** (db / 20)
const level = (peak: number): number => 20 * Math.log10(Math.max(peak, 1e-12))
const rate = (ms: number): number => ms > 0 ? 1 - Math.exp(-1 / (ms * PER_MS)) : 1

/** The bend belongs to the point just left. At zero the line is straight. */
export function bendAt(t: number, bend: number): number {
  return bend < 0 ? 1 - (1 - t) ** (2 ** (3 * bend)) : t ** (2 ** (-3 * bend))
}

/** At a jump, the last point there is heard. */
export function soundValueAt(input: SoundValue, atMs: number, fallback = 0): number {
  if (typeof input === "number") return input
  const { over } = input
  let low = 0
  let high = over.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if ((over[mid]?.atMs ?? 0) <= atMs) low = mid + 1
    else high = mid
  }
  const before = over[low - 1]
  const after = over[low]
  if (!before || !after) return before?.value ?? after?.value ?? fallback
  return before.value + (after.value - before.value) * bendAt((atMs - before.atMs) / (after.atMs - before.atMs), before.bend)
}

function highest({ values }: SoundEffect, name: string, fallback: number): number {
  const given = values[name]
  if (typeof given === "number") return given
  return given?.over.length ? given.over.reduce((most, point) => Math.max(most, point.value), -Infinity) : fallback
}

/** Interpolate between fixed instants so changing the reader's piece size changes nothing. */
function control(effect: SoundEffect, name: string, fallback: number, low = -120, high = 120): (at: number) => number {
  const input = effect.values[name] ?? fallback
  if (typeof input === "number") {
    const held = clamp(input, low, high)
    return () => held
  }
  let atFirst = NaN
  let first = 0
  let rise = 0
  return at => {
    const from = Math.floor(at / CHANGE_EVERY) * CHANGE_EVERY
    if (atFirst !== from) {
      atFirst = from
      first = soundValueAt(input, from / PER_MS, fallback)
      rise = (soundValueAt(input, (from + CHANGE_EVERY) / PER_MS, fallback) - first) / CHANGE_EVERY
    }
    return clamp(first + (at - from) * rise, low, high)
  }
}

const delayOf = ({ kind }: SoundEffect): number => kind === "HardLimiter" ? LOOK_AHEAD : 0
export const effectDelay = (effects: readonly SoundEffect[]): number => effects.reduce((sum, effect) => sum + delayOf(effect), 0)

function rememberedMs(effect: SoundEffect): number {
  const most = (key: string, fallback: number) => Math.max(0, highest(effect, key, fallback))
  switch (effect.kind) {
    case "Echo": {
      const again = clamp(most("again", 0.4), 0, 0.999)
      const times = again === 0 ? 1 : Math.ceil(Math.log(LAST) / Math.log(again))
      return clamp(most("delayMs", 250), 1 / PER_MS, 10_000) * times
    }
    case "Room": return most("beforeMs", 0) + most("seconds", 1) * 1_000
    case "Gate": return most("holdMs", 50) + 3 * most("releaseMs", 100)
    case "Compressor": case "SoftLimiter": case "HardLimiter": return 3 * most("releaseMs", 100)
    case "Chorus": return 20
    case "Phaser": return 500
    case "LowPass": case "HighPass": case "BandPass": case "LowShelf": case "HighShelf": return 500
    case "CoarseSound": return most("keepsEvery", 2) / PER_MS
    default: return 0
  }
}

export const effectMemory = (effects: readonly SoundEffect[]): number =>
  effects.reduce((sum, effect) => sum + Math.ceil(rememberedMs(effect) * PER_MS), 0)

/** Each pair goes through left first, then right. Only the envelope follower sees both together. */
type Side = 0 | 1
type Processor = (x: number, side: Side, at: number, peak: number, video: number) => number

/** Two poles, two zeros, transposed direct form II. Each side remembers its own last two sums. */
function filter(effect: SoundEffect): Processor {
  const hz = control(effect, "hz", 1_000, 10, RATE / 2 - 10)
  const sharpness = control(effect, "sharpness", Math.SQRT1_2, 0.05, 100)
  const db = control(effect, "db", 0, -60, 60)
  const channel = () => ({ one: 0, two: 0 })
  const sums = [channel(), channel()] as const
  let b0 = 0, b1 = 0, b2 = 0, a1 = 0, a2 = 0
  let lastHz = NaN, lastQ = NaN, lastDb = NaN
  function tune(f: number, q: number, change: number) {
    if (f === lastHz && q === lastQ && change === lastDb) return
    lastHz = f
    lastQ = q
    lastDb = change
    const w = 2 * Math.PI * f / RATE
    const c = Math.cos(w)
    const alpha = Math.sin(w) / (2 * q)
    if (effect.kind === "LowShelf" || effect.kind === "HighShelf") {
      const a = gain(change / 2)
      const direction = effect.kind === "LowShelf" ? 1 : -1
      const slope = Math.sqrt(2 * a) * Math.sin(w)
      const top = a + 1 - direction * (a - 1) * c
      const bottom = a + 1 + direction * (a - 1) * c
      const denominator = bottom + slope
      b0 = a * (top + slope) / denominator
      b1 = 2 * a * (direction * (a - 1) - (a + 1) * c) / denominator
      b2 = a * (top - slope) / denominator
      a1 = -2 * (direction * (a - 1) + (a + 1) * c) / denominator
      a2 = (bottom - slope) / denominator
    } else {
      const scale = 1 / (1 + alpha)
      const high = effect.kind === "HighPass"
      const band = effect.kind === "BandPass"
      b0 = (band ? alpha : (1 + (high ? c : -c)) / 2) * scale
      b1 = band ? 0 : (high ? -2 : 2) * b0
      b2 = band ? -b0 : b0
      a1 = -2 * c * scale
      a2 = (1 - alpha) * scale
    }
  }
  return (x, side, at) => {
    if (!side) tune(hz(at), sharpness(at), db(at))
    const sum = sums[side]
    const y = b0 * x + sum.one
    sum.one = b1 * x - a1 * y + sum.two
    sum.two = b2 * x - a2 * y
    return y
  }
}

/** Circular memory. An advancing clock also aligns a seek to the proper turn of a delay. */
class Past {
  readonly #rows: readonly [Float32Array, Float32Array]
  constructor(length: number) {
    const count = Math.ceil(length) + 2
    this.#rows = [new Float32Array(count), new Float32Array(count)]
  }
  put(side: Side, at: number, value: number): void {
    const row = this.#rows[side]
    row[((at % row.length) + row.length) % row.length] = value
  }
  get(side: Side, at: number): number {
    const row = this.#rows[side]
    const whole = Math.floor(at)
    const i = ((whole % row.length) + row.length) % row.length
    const left = row[i] ?? 0
    return left + ((row[(i + 1) % row.length] ?? 0) - left) * (at - whole)
  }
}

/** The peak of either side turns both down together, so a voice stays where it stood. */
function dynamics(effect: SoundEffect): Processor {
  const attack = control(effect, "attackMs", 5, 0, 60_000)
  const release = control(effect, "releaseMs", 100, 0, 60_000)
  const hold = control(effect, "holdMs", 50, 0, 60_000)
  const under = control(effect, "underDb", -40)
  const down = control(effect, "downToDb", -80, -120, 0)
  const ceiling = control(effect, "ceilingDb", -1.5)
  const from = control(effect, "fromDb", -18)
  const ratio = control(effect, "ratio", 4, 1, 100)
  const knee = control(effect, "kneeDb", 0, 0, 60)
  const lift = control(effect, "liftDb", 0)
  const ahead = delayOf(effect)
  const delay = new Past(ahead)
  const peaks: { at: number, over: number }[] = []
  let openUntil = -Infinity
  let share = effect.kind === "Gate" ? gain(down(0)) : 1
  return (x, side, at, peak) => {
    if (side === 0) {
      let target: number
      let closing: boolean
      if (effect.kind === "Gate") {
        if (peak >= gain(under(at))) openUntil = at + hold(at) * PER_MS
        target = at <= openUntil ? 1 : gain(down(at))
        closing = target > share
      } else if (effect.kind === "Compressor") {
        const d = level(peak) - from(at)
        const width = knee(at)
        const above = Math.abs(d) < width / 2 ? (d + width / 2) ** 2 / (2 * width) : Math.max(d, 0)
        target = gain(lift(at) - above * (1 - 1 / ratio(at)))
        closing = target < share
      } else {
        const over = peak / gain(ceiling(at))
        if (ahead) {
          while ((peaks.at(-1)?.over ?? Infinity) <= over) peaks.pop()
          peaks.push({ at, over })
          if ((peaks[0]?.at ?? 0) < at - ahead) peaks.shift()
          target = 1 / Math.max(1, peaks[0]?.over ?? 0)
        } else target = over > 0 ? Math.tanh(over) / over : 1
        closing = target < share
      }
      const immediate = effect.kind === "SoftLimiter" || effect.kind === "HardLimiter"
      share += (target - share) * rate(closing ? (immediate ? 0 : attack(at)) : release(at))
    }
    if (!ahead) return share * x
    delay.put(side, at, x)
    return delay.get(side, at - ahead) * share
  }
}

/** Four combs with unrelated lengths and a little less treble on each return. */
function room(effect: SoundEffect): Processor {
  const before = control(effect, "beforeMs", 0, 0, 1_000)
  const seconds = control(effect, "seconds", 1, 0.01, 60)
  const damping = control(effect, "damping", 0.4, 0, 0.99)
  const initial = new Past(PER_MS * clamp(highest(effect, "beforeMs", 0), 0, 1_000))
  const paths = [1_117, 1_277, 1_423, 1_613].map(length => ({
    length, past: new Past(length + 23), dull: new Float64Array(2),
  }))
  return (x, side, at) => {
    initial.put(side, at, x)
    const source = initial.get(side, at - before(at) * PER_MS)
    let reflections = 0
    for (const { length, past, dull } of paths) {
      const travel = length + 23 * side
      const old = past.get(side, at - travel)
      const returned = old + ((dull[side] ?? 0) - old) * damping(at)
      dull[side] = returned
      past.put(side, at, source + returned * LAST ** (travel / (seconds(at) * RATE)))
      reflections += old
    }
    return reflections / paths.length
  }
}

function coloured(effect: SoundEffect): Processor {
  const drive = control(effect, "driveDb", 6)
  const delay = control(effect, "delayMs", 250, 1 / PER_MS, 10_000)
  const again = control(effect, "again", 0.4, 0, 0.999)
  const depth = control(effect, "depth", 0.5, 0, 1)
  const speed = control(effect, "turnsASecond", 0.5, 0, 50)
  const count = control(effect, "stages", 4, 1, 32)
  const steps = [new Float64Array(32), new Float64Array(32)] as const
  const last = new Float64Array(2)
  const space = effect.kind === "Echo" ? clamp(highest(effect, "delayMs", 250), 1 / PER_MS, 10_000) : 20
  const past = new Past(PER_MS * space)
  return (x, side, at, _peak, video) => {
    if (effect.kind === "Saturation") return Math.tanh(gain(drive(at)) * x)
    if (effect.kind === "Echo") {
      const reflection = past.get(side, at - delay(at) * PER_MS)
      past.put(side, at, x + reflection * again(at))
      return reflection
    }
    const turn = depth(at) * Math.sin(2 * Math.PI * speed(at) * video / RATE)
    if (effect.kind === "Chorus") {
      past.put(side, at, x)
      return past.get(side, at - (10 + 9 * turn) * PER_MS)
    }
    const tangent = Math.tan(Math.PI * (1_000 * 4 ** turn) / RATE)
    const coefficient = (1 - tangent) / (1 + tangent)
    const sums = steps[side]
    let next = x + (last[side] ?? 0) * again(at)
    for (let stage = 0; stage < Math.round(count(at)); stage += 1) {
      const filtered = (sums[stage] ?? 0) - coefficient * next
      sums[stage] = next + coefficient * filtered
      next = filtered
    }
    last[side] = next
    return next
  }
}

function make(effect: SoundEffect): Processor {
  switch (effect.kind) {
    case "LowPass": case "HighPass": case "BandPass": case "LowShelf": case "HighShelf": return filter(effect)
    case "Gate": case "SoftLimiter": case "HardLimiter": case "Compressor": return dynamics(effect)
    case "Gain": {
      const db = control(effect, "db", 0)
      return (x, _side, at) => x * gain(db(at))
    }
    case "CoarseSound": {
      const bits = control(effect, "bits", 8, 1, 24)
      const every = control(effect, "keepsEvery", 2, 1, RATE)
      const kept = new Float64Array(2)
      return (x, side, at) => {
        if (at % Math.round(every(at)) === 0) {
          const steps = 2 ** (Math.round(bits(at)) - 1)
          kept[side] = Math.round(x * steps) / steps
        }
        return kept[side] ?? 0
      }
    }
    case "Room": case "Saturation": case "Echo": case "Chorus": case "Phaser": {
      const mix = control(effect, "mix", 0.5, 0, 1)
      const wet = effect.kind === "Room" ? room(effect) : coloured(effect)
      return (x, side, at, peak, video) => x + (wet(x, side, at, peak, video) - x) * mix(at)
    }
    // A pitched sound is already in its file, made at its new speed and pitch before the other effects.
    case "Pitch": return x => x
  }
}

/** Every call carries on from the preceding pair. Feed silence after the last input to hear the tail. */
export class SoundEffects {
  readonly delay: number
  readonly memory: number
  readonly #processors: readonly { apply: Processor, delay: number }[]
  #at: number
  #video: number

  constructor(effects: readonly SoundEffect[], fromValue = 0, atVideoValue = fromValue) {
    this.#processors = effects.map(effect => ({ apply: make(effect), delay: delayOf(effect) }))
    this.#at = fromValue
    this.#video = atVideoValue
    this.delay = effectDelay(effects)
    this.memory = effectMemory(effects)
  }

  process(left: Float32Array, right: Float32Array): void {
    let delay = 0
    for (const step of this.#processors) {
      for (let i = 0; i < left.length; i += 1) {
        const one = left[i] ?? 0
        const two = right[i] ?? 0
        const peak = Math.max(Math.abs(one), Math.abs(two))
        const at = this.#at + i - delay
        const video = this.#video + i - delay
        left[i] = step.apply(one, 0, at, peak, video)
        right[i] = step.apply(two, 1, at, peak, video)
      }
      delay += step.delay
    }
    this.#at += left.length
    this.#video += left.length
  }
}

/** Fourth order at each end. The other notes are the original minus this band, so at full level the sum is exact. */
export class SpeechBand {
  readonly #filters = (["HighPass", "LowPass"] as const).flatMap(kind =>
    [0.5411961, 1.306563].map(sharpness => filter({ kind, values: { hz: kind === "HighPass" ? 250 : 4_000, sharpness } })))

  process(left: Float32Array, right: Float32Array, shares: Float64Array): void {
    for (let i = 0; i < left.length; i += 1) {
      let one = left[i] ?? 0
      let two = right[i] ?? 0
      for (const take of this.#filters) {
        one = take(one, 0, i, 0, i)
        two = take(two, 1, i, 0, i)
      }
      const change = (shares[i] ?? 1) - 1
      left[i] = (left[i] ?? 0) + change * one
      right[i] = (right[i] ?? 0) + change * two
    }
  }
}
