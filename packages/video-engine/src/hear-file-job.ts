import { Bands, ROW_MS, stereo } from "./bands.ts"
import { BeatReader } from "./beats.ts"
import { makeSound } from "./film-sound.ts"
import type { JobInput, JobValue } from "./jobs.ts"
import { SoundEnergy } from "./loudness-file.ts"
import { VALUES_PER_MS } from "./sound-lanes.ts"
import { SoundMix } from "./sound-mix.ts"
import type { FilmSound } from "./sound-passes.ts"
import { readingOf } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"
import { VoiceTone } from "./voice-tone.ts"

type Heard = JobValue<"hear">
type Order = Exclude<JobInput<"hear">, { file: string }>
const SILENCE = 10 ** (-50 / 20)

/** BS.1770, with the same two gates and 400 ms windows as the file's film-loudness.ts. */
export function lufsOfEnergy(rows: Float32Array): number | null {
  const values = Array.from({ length: Math.max(1, rows.length - 3) }, (_, i) =>
    ((rows[i] ?? 0) + (rows[i + 1] ?? 0) + (rows[i + 2] ?? 0) + (rows[i + 3] ?? 0)) / 4)
  const absolute = 10 ** ((-70 + 0.691) / 10)
  const loud = (floor: number) => {
    let count = 0, sum = 0
    for (const value of values) if (value >= floor) {
      count += 1
      sum += value
    }
    return count ? sum / count : 0
  }
  const energy = loud(Math.max(absolute, loud(absolute) / 10))
  return energy ? 10 * Math.log10(energy) - 0.691 : null
}

class Listening {
  readonly #from: number
  readonly #words: Order["words"]
  readonly #bands = new Bands()
  readonly #energy = new SoundEnergy()
  readonly #beat = new BeatReader()
  readonly #tone = new VoiceTone()
  readonly #levels: number[] = []
  readonly #seconds: number[][] = []
  #peak = 0

  constructor(from: number, words: Order["words"]) {
    this.#from = from
    this.#words = words
  }

  take(samples: Float32Array): void {
    this.#energy.hear(samples)
    if (this.#words.length) this.#tone.take(samples)
    this.#bands.take(samples, row => this.#row(row))
    for (const value of samples) this.#peak = Math.max(this.#peak, Math.abs(value))
  }

  #row(row: Float32Array): void {
    this.#beat.take(row)
    if (this.#levels.length % 100 === 0) this.#seconds.push([0, 0, 0])
    this.#levels.push(row[0] ?? 0)
    const second = this.#seconds.at(-1)
    if (second) for (let i = 0; i < 3; i += 1) second[i] = (second[i] ?? 0) + (row[i + 1] ?? 0) ** 2
  }

  report(): Heard {
    this.#bands.finish(row => this.#row(row))
    const offset = (ms: number) => this.#from + ms
    const energy = this.#energy.values()
    const bySecond = this.#seconds.map((row, i) => {
      const mean = (at: number) => Math.sqrt((row[at] ?? 0) / Math.min(100, this.#levels.length - i * 100))
      return { atMs: offset(i * 1_000), low: mean(0), middle: mean(1), high: mean(2), lufs: lufsOfEnergy(energy.subarray(i * 10, i * 10 + 10)) }
    })
    const silences = []
    let since = 0
    for (let i = 0; i <= this.#levels.length; i += 1) {
      if ((this.#levels[i] ?? 1) < SILENCE) continue
      if ((i - since) * ROW_MS >= 300) silences.push({ fromMs: offset(since * ROW_MS), toMs: offset(i * ROW_MS) })
      since = i + 1
    }
    const { atMs, hits, parts, ...beats } = this.#beat.result()
    return {
      ...beats, atMs: atMs.map(offset), hits: hits.map(offset), parts: parts.map(offset),
      lufs: lufsOfEnergy(energy), peakDb: this.#peak ? 20 * Math.log10(this.#peak) : null,
      bySecond, silences, ...this.#tone.tell(this.#words, this.#levels, this.#from),
    }
  }
}

async function mix(order: Order, listen: Listening, tools: Tools, signal: AbortSignal): Promise<void> {
  const { groups, effects, loudness, lengthMs, fromMs = 0, toMs = lengthMs } = order
  const sounds: FilmSound[] = []
  const readings = new Map<string, FilmSound["reading"]>()
  for (const { path, kind, track, startMs, endMs, atMs, clockPpm = 0, lines, ...extra } of order.sounds) {
    const key = track + ":" + path
    const reading = readings.get(key) ?? await readingOf({ path, kind, track }, tools, signal)
    if (!reading) continue
    readings.set(key, reading)
    const toMs = atMs + endMs - startMs
    const fade = Math.min(10, (toMs - atMs) / 2)
    sounds.push({
      ...extra, path, kind, track, reading, fromMs: atMs, toMs, clockPpm, fileFromMs: startMs,
      lines: lines ?? [[[atMs, 0], [atMs + fade, fade / 10], [toMs - fade, fade / 10], [toMs, 0]]],
    })
  }
  const before = new SoundMix(sounds, { groups, effects }).memory + 2_000 * VALUES_PER_MS
  const start = fromMs * VALUES_PER_MS
  const from = Math.max(0, start - before)
  const until = Math.min(toMs, lengthMs) * VALUES_PER_MS
  let at = from
  const heard = sounds.filter(sound => sound.toMs * VALUES_PER_MS > from && sound.fromMs * VALUES_PER_MS < until)
  const level = loudness ? { liftDb: loudness.liftDb, turnedDownDb: 0 } : null
  await makeSound({ sounds: heard, groups, effects, from, until }, level, tools, signal, async values => {
    const skip = Math.max(0, start - at) * 2
    if (skip < values.length) listen.take(values.subarray(skip))
    at += values.length / 2
  })
}

/** The engine hears either a file of the agent or the sounds the page would order for a finished film. */
export async function hearFile(order: JobInput<"hear">, tools: Tools, signal: AbortSignal): Promise<Heard> {
  const from = order.fromMs ?? 0
  const listener = new Listening(from, "words" in order ? order.words : [])
  if ("file" in order) {
    const kind = /\.(mkv|webm|mov|mp4|m4v)$/i.test(order.file) ? "Recording" : "Sound"
    let at = 0
    const until = (order.toMs ?? Infinity) * VALUES_PER_MS
    for await (const values of stereo({ path: order.file, kind, track: 0 }, tools, signal)) {
      const start = Math.max(0, from * VALUES_PER_MS - at) * 2
      if (start < values.length) listener.take(values.subarray(start, (until - at) * 2))
      at += values.length / 2
      if (at >= until) break
    }
  } else await mix(order, listener, tools, signal)
  return listener.report()
}
