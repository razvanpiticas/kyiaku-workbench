import { open } from "node:fs/promises"

import type { JobInput, SoundPlace } from "./jobs.ts"
import { opened } from "./open-recording.ts"
import { RunningProgram } from "./running-program.ts"
import { RATE } from "./sound-lanes.ts"
import { whole } from "./sound-levels.ts"
import { atItsTime, readingOf } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"

/** One row every 10 ms. The first four columns are loudness, low, middle, high. */
export const ROW_MS = 10
export const ROW_SIZE = 68
export const ROW_SAMPLES = RATE * ROW_MS / 1_000
const COLUMNS = ROW_SIZE - 4
const SIZE = 4_096
const LOW_HZ = 30
const HIGH_HZ = 16_000
const window = Float64Array.from({ length: SIZE }, (_, i) => (1 - Math.cos(2 * Math.PI * i / SIZE)) / 2)
const powerOfWindow = window.reduce((sum, value) => sum + value * value, 0) * SIZE
const cosine = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.cos(2 * Math.PI * i / SIZE))
const sine = cosine.map((_, i) => -Math.sin(2 * Math.PI * i / SIZE))
const reversed = Uint16Array.from({ length: SIZE }, (_, i) => {
  let index = 0
  for (let step = SIZE; step > 1; step /= 2) {
    index = index * 2 + i % 2
    i >>= 1
  }
  return index
})
const columns = Uint8Array.from({ length: SIZE / 2 + 1 }, (_, i) => {
  const hz = Math.max(LOW_HZ, i * RATE / SIZE)
  const fraction = Math.log(hz / LOW_HZ) / Math.log(HIGH_HZ / LOW_HZ)
  return 4 + Math.min(COLUMNS - 1, Math.floor(fraction * COLUMNS))
})

/** Both sides together in one Fourier transform. The two opposite bins together hold both sides' power, even in opposite phase. */
function transform(real: Float64Array, imag: Float64Array): void {
  for (let size = 2; size <= SIZE; size *= 2) {
    const half = size / 2
    for (let start = 0; start < SIZE; start += size) {
      for (let i = 0; i < half; i += 1) {
        const a = start + i
        const b = a + half
        const c = cosine[i * SIZE / size] ?? 0
        const s = sine[i * SIZE / size] ?? 0
        const x = c * (real[b] ?? 0) - s * (imag[b] ?? 0)
        const y = s * (real[b] ?? 0) + c * (imag[b] ?? 0)
        real[b] = (real[a] ?? 0) - x
        imag[b] = (imag[a] ?? 0) - y
        real[a] = (real[a] ?? 0) + x
        imag[a] = (imag[a] ?? 0) + y
      }
    }
  }
}

/** Streaming measurement. The window is centred on the row, so a change appears when it is heard. */
export class Bands {
  readonly #left = new Float32Array(SIZE)
  readonly #right = new Float32Array(SIZE)
  readonly #real = new Float64Array(SIZE)
  readonly #imag = new Float64Array(SIZE)
  readonly #levels: number[] = []
  #sum = 0
  #at = 0
  #next = ROW_SAMPLES / 2 + SIZE / 2

  take(samples: Float32Array, keep: (row: Float32Array) => void): void {
    for (let i = 0; i < samples.length; i += 2) {
      const l = samples[i] ?? 0
      const r = samples[i + 1] ?? 0
      this.#sum += (l * l + r * r) / 2
      this.#put(l, r, keep)
      if (this.#at % ROW_SAMPLES === 0) {
        this.#levels.push(Math.sqrt(this.#sum / ROW_SAMPLES))
        this.#sum = 0
      }
    }
  }

  finish(keep: (row: Float32Array) => void): void {
    if (this.#at % ROW_SAMPLES) this.#levels.push(Math.sqrt(this.#sum / (this.#at % ROW_SAMPLES)))
    while (this.#levels.length) this.#put(0, 0, keep)
  }

  #put(left: number, right: number, keep: (row: Float32Array) => void): void {
    this.#left[this.#at % SIZE] = left
    this.#right[this.#at % SIZE] = right
    this.#at += 1
    if (this.#at < this.#next) return
    this.#next += ROW_SAMPLES
    for (let i = 0; i < SIZE; i += 1) {
      const slot = reversed[i] ?? 0
      const index = (i + this.#at) % SIZE
      this.#real[slot] = (this.#left[index] ?? 0) * (window[i] ?? 0)
      this.#imag[slot] = (this.#right[index] ?? 0) * (window[i] ?? 0)
    }
    transform(this.#real, this.#imag)
    const row = new Float32Array(ROW_SIZE)
    for (let i = 0; i < SIZE; i += 1) {
      const bin = Math.min(i, SIZE - i)
      const hz = bin * RATE / SIZE
      const group = hz < 250 ? 1 : hz < 4_000 ? 2 : 3
      const column = columns[bin] ?? 4
      const power = ((this.#real[i] ?? 0) ** 2 + (this.#imag[i] ?? 0) ** 2) / (powerOfWindow * 2)
      row[group] = (row[group] ?? 0) + power
      row[column] = (row[column] ?? 0) + power
    }
    for (let i = 1; i < row.length; i += 1) row[i] = Math.sqrt(row[i] ?? 0)
    row[0] = this.#levels.shift() ?? 0
    keep(row)
  }
}

/** Pairs of float values in the same order and at the same rate as a film. */
export async function* stereo(place: SoundPlace, tools: Tools, signal: AbortSignal): AsyncGenerator<Float32Array> {
  const reading = await readingOf(place, tools, signal)
  if (!reading) throw new Error("This file has no readable sound.")
  const filter = reading.stereo + ",aresample=" + RATE + ":" + atItsTime(place.kind)
  const args = ["-v", "error", ...reading.times, ...opened(place.path, place.kind), "-map", "0:a:" + place.track, "-af", filter, "-f", "f32le", "pipe:1"]
  const program = new RunningProgram({ file: tools.ffmpeg, folder: tools.folder, args }, signal)
  let rest: Buffer = Buffer.alloc(0)
  try {
    for await (const bytes of program.outputInPieces()) {
      const all = rest.length ? Buffer.concat([rest, bytes]) : bytes
      const length = all.length - all.length % 8
      yield new Float32Array(Uint8Array.from(all.subarray(0, length)).buffer)
      rest = all.subarray(length)
    }
    await program.ended
  } finally {
    await program.stop()
  }
}

export async function writeBands({ file, lengthMs, ...sound }: JobInput<"bands">, tools: Tools, signal: AbortSignal, share: (value: number) => void): Promise<void> {
  await whole([file], async ([part]) => {
    const output = await open(part, "w")
    const bands = new Bands()
    const rows: Buffer[] = []
    const add = (row: Float32Array) => rows.push(Buffer.from(row.buffer))
    let count = 0
    try {
      for await (const values of stereo(sound, tools, signal)) {
        bands.take(values, add)
        if (rows.length >= 100) {
          count += rows.length
          await output.writeFile(Buffer.concat(rows.splice(0)))
          share(Math.min(0.99, count * ROW_MS / lengthMs))
        }
      }
      bands.finish(add)
      if (rows.length) await output.writeFile(Buffer.concat(rows))
    } finally {
      await output.close()
    }
  })
}
