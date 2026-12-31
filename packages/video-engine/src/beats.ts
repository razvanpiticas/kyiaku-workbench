import { createReadStream } from "node:fs"
import { writeFile } from "node:fs/promises"

import { ROW_MS, ROW_SIZE } from "./bands.ts"
import type { JobInput, JobValue } from "./jobs.ts"
import { SongParts } from "./song-parts.ts"
import { whole } from "./sound-levels.ts"

const ROW_BYTES = ROW_SIZE * Float32Array.BYTES_PER_ELEMENT
const ROWS_PER_MINUTE = 60_000 / ROW_MS
const FAST = Math.floor(ROWS_PER_MINUTE / 200)
const SLOW = Math.ceil(ROWS_PER_MINUTE / 60)
const AROUND = 25

/** The best neighbour of an expected beat. A beat between two rows can land on either. */
function strongest(rises: readonly number[], from: number, to: number): number {
  let best = Math.max(0, Math.round(from))
  for (let at = best + 1; at <= Math.min(Math.round(to), rises.length - 1); at += 1) {
    if ((rises[at] ?? 0) > (rises[best] ?? 0)) best = at
  }
  return best
}

function peaks(rises: readonly number[]): number[] {
  const found: number[] = []
  let sum = rises.slice(0, AROUND).reduce((a, b) => a + b, 0)
  for (let at = 0; at < rises.length; at += 1) {
    sum += (rises[at + AROUND] ?? 0) - (rises[at - AROUND - 1] ?? 0)
    const here = rises[at] ?? 0
    const others = Math.min(AROUND, at) + Math.min(AROUND, rises.length - at - 1)
    if (here > Math.max(0.0001, 4 * (sum - here) / Math.max(1, others)) && strongest(rises, at - 5, at + 5) === at) found.push(at)
  }
  return found
}

function periodOf(rises: readonly number[], hits: readonly number[]): number {
  let best = 0
  let period = 0
  for (let distance = FAST; distance <= SLOW; distance += 1) {
    let score = 0
    let matches = 0
    for (const hit of hits) {
      const expected = hit + distance
      const next = strongest(rises, expected - 2, expected + 2)
      const shared = Math.min(rises[hit] ?? 0, rises[next] ?? 0)
      score += shared * (1 - 0.3 * Math.abs(next - expected))
      if (shared > 0) matches += 1
    }
    if (score > best && matches >= 2) {
      best = score
      period = distance
    }
  }
  return period
}

function tracked(rises: readonly number[], hits: readonly number[], distance: number): number[] {
  if (!distance) return []
  let anchor = 0
  let best = 0
  for (const hit of hits) {
    let score = 0
    for (let at = hit; at < Math.min(rises.length, hit + 8 * distance); at += distance) {
      score += rises[strongest(rises, at - 2, at + 2)] ?? 0
    }
    if (score > best) {
      anchor = hit
      best = score
    }
  }
  const beats = [anchor]
  for (const direction of [-1, 1]) {
    const rest: number[] = []
    let at = anchor
    for (;;) {
      const expected = at + direction * distance
      if (expected < 0 || expected >= rises.length) break
      const found = strongest(rises, expected - distance * 0.18, expected + distance * 0.18)
      at = (rises[found] ?? 0) > 0.0001 ? found : expected
      rest.push(at)
    }
    if (direction < 0) beats.unshift(...rest.reverse())
    else beats.push(...rest)
  }
  return beats
}

/** Fits a row of beats to rises over all bands, then checks the timing and how distinctly the beats stand out. */
export function beatsOf(rises: readonly number[]): Omit<JobValue<"beats">, "parts"> {
  const hits = peaks(rises)
  const beats = tracked(rises, hits, periodOf(rises, hits))
  const distances = beats.slice(1).map((beat, i) => beat - (beats[i] ?? 0)).sort((a, b) => a - b)
  const median = distances[Math.floor(distances.length / 2)] ?? 0
  const onTime = distances.filter(value => Math.abs(value - median) <= median * 0.06).length
  const onBeat = beats.reduce((sum, beat) => sum + (rises[beat] ?? 0), 0)
  const between = rises.reduce((sum, value) => sum + value, 0) - onBeat
  const hitSet = new Set(hits)
  const isSteady = beats.length >= 4 && onTime >= distances.length * 0.9 && beats.filter(at => hitSet.has(at)).length >= 0.9 * beats.length
    && onBeat / beats.length > 2 * between / Math.max(1, rises.length - beats.length)
  const span = (beats.at(-1) ?? 0) - (beats[0] ?? 0)
  const bpm = span ? Math.round(10 * ROWS_PER_MINUTE * distances.length / span) / 10 : null
  return { isSteady, atMs: beats.map(at => at * ROW_MS), hits: hits.map(at => at * ROW_MS), bpm }
}

export class BeatReader {
  readonly #parts = new SongParts()
  readonly #rises: number[] = []
  #last = new Float32Array(ROW_SIZE)

  take(row: Float32Array): void {
    this.#parts.take(row)
    let change = 0
    for (let i = 4; i < row.length; i += 1) change += Math.max(0, (row[i] ?? 0) - (this.#last[i] ?? 0))
    // Give an attack its own 10 ms row even where it is shorter than the analysis window.
    const attack = Math.max(0, (row[0] ?? 0) - (this.#last[0] ?? 0))
    this.#rises.push(change / 8 + attack)
    this.#last.set(row)
  }

  result(): JobValue<"beats"> {
    return { ...beatsOf(this.#rises), parts: this.#parts.boundaries() }
  }
}

export async function writeBeats({ bands, file }: JobInput<"beats">, signal: AbortSignal): Promise<JobValue<"beats">> {
  const reader = new BeatReader()
  let rest: Buffer = Buffer.alloc(0)
  for await (const chunk of createReadStream(bands, { signal })) {
    const bytes = Buffer.concat([rest, chunk as Buffer])
    let from = 0
    for (; from + ROW_BYTES <= bytes.length; from += ROW_BYTES) reader.take(new Float32Array(bytes.buffer, bytes.byteOffset + from, ROW_SIZE))
    rest = bytes.subarray(from)
  }
  if (rest.length) throw new Error("The last row of bands is incomplete.")
  const beats = reader.result()
  await whole([file], ([part]) => writeFile(part, JSON.stringify(beats)))
  return beats
}
