import { open, rm, type FileHandle } from "node:fs/promises"

import type { MadeAs } from "@workbench/contracts"

import { stereo } from "./bands.ts"
import type { JobInput } from "./jobs.ts"
import { RunningProgram } from "./running-program.ts"
import { soundValueAt } from "./sound-effects.ts"
import { RATE, VALUES_PER_MS } from "./sound-lanes.ts"
import { whole } from "./sound-levels.ts"
import { beginStretch } from "./stretch-host.ts"
import type { Tools } from "./tools.ts"
import { Turns } from "./turns.ts"

const turns = new Turns(1)
const SLOW_PERCENT = 50
const FAST_PERCENT = 200
const PAIR_BYTES = 2 * Float32Array.BYTES_PER_ELEMENT

/** Same integral as the page's speeds.ts. Both directions use the speed of the nearest point outside the curve. */
export function msOfFile(points: MadeAs["speed"], elapsedMs: number): number {
  const first = points[0]
  if (!first) return elapsedMs
  let sum = Math.min(elapsedMs, first.atMs) * first.percent
  for (const [i, point] of points.entries()) {
    if (elapsedMs <= point.atMs) break
    const next = points[i + 1]
    if (!next) return (sum + (elapsedMs - point.atMs) * point.percent) / 100
    const width = next.atMs - point.atMs
    if (width <= 0) throw new RangeError("Give each speed a later moment than the one before it.")
    const through = Math.min(1, (elapsedMs - point.atMs) / width)
    const power = 1 + 2 ** (-3 * Math.abs(point.bend))
    const area = point.bend < 0 ? through - (1 - (1 - through) ** power) / power : through ** power / power
    sum += width * (point.percent * through + (next.percent - point.percent) * area)
  }
  return sum / 100
}

type Read = (first: number, length: number, backwards: boolean) => Promise<Float32Array>

/** One four-second neighbourhood of a decoded file. A reverse pass reads the same blocks as a forward pass. */
class Neighbourhood {
  readonly #file: FileHandle
  readonly #loop: boolean
  readonly #length: number
  #at = 0
  #pairs = new Float32Array(0)

  constructor(file: FileHandle, length: number, loop: boolean) {
    this.#file = file
    this.#length = length
    this.#loop = loop
  }

  async read(first: number, count: number, backwards: boolean): Promise<Float32Array> {
    const values = new Float32Array(count * 2)
    for (let i = 0; i < count; i += 1) {
      let at = first + (backwards ? count - 1 - i : i)
      if (this.#loop && this.#length) at = (at % this.#length + this.#length) % this.#length
      if (at < 0 || at >= this.#length) continue
      if (at < this.#at || at >= this.#at + this.#pairs.length / 2) await this.#fill(at)
      const j = (at - this.#at) * 2
      values[2 * i] = this.#pairs[j] ?? 0
      values[2 * i + 1] = this.#pairs[j + 1] ?? 0
    }
    return values
  }

  async #fill(at: number): Promise<void> {
    this.#at = Math.max(0, at - 2 * RATE)
    this.#pairs = new Float32Array(Math.min(this.#length - this.#at, 4 * RATE) * 2)
    const bytes = new Uint8Array(this.#pairs.buffer)
    for (let read = 0; read < bytes.length;) {
      const current = await this.#file.read(bytes, read, bytes.length - read, this.#at * PAIR_BYTES + read)
      if (!current.bytesRead) throw new Error("The decoded sound ended early.")
      read += current.bytesRead
    }
  }
}

/** Every output block names its own place in the source. Account for the processing delay once at the beginning. */
export async function playAtSpeed(as: MadeAs, read: Read, write: (pairs: Float32Array) => Promise<void>, signal: AbortSignal): Promise<void> {
  const stretch = await beginStretch(as.speed.some(({ percent }) => Math.abs(percent) < SLOW_PERCENT || Math.abs(percent) > FAST_PERCENT))
  const length = as.lengthMs * VALUES_PER_MS
  const place = (value: number) => ((as.clipFromMs ?? 0) + msOfFile(as.speed, value / VALUES_PER_MS)) * VALUES_PER_MS
  for (let at = -stretch.latency; at < length; at += stretch.block) {
    signal.throwIfAborted()
    const count = Math.min(stretch.block, length - at)
    const reached = at + stretch.latency
    const centre = place(reached)
    const speed = (place(reached + count) - centre) / count
    const pairs = await read(Math.round(centre - stretch.latency), stretch.input, speed < 0)
    const pitch = soundValueAt(as.semitones, reached / VALUES_PER_MS)
    const out = stretch.at(pairs, count, Math.abs(speed), pitch)
    if (at + count <= 0) continue
    const values = at < 0 ? out.subarray(-at * 2) : out
    if (place(at) === place(at + count)) values.fill(0)
    await write(values)
  }
}

export function changeSound({ as, file, ...place }: JobInput<"makeSound">, tools: Tools, signal: AbortSignal, share: (value: number) => void): Promise<void> {
  return turns.take(async () => {
    signal.throwIfAborted()
    const path = file + ".decoded"
    const raw = await open(path, "w+")
    try {
      let length = 0
      for await (const pairs of stereo(place, tools, signal)) {
        await raw.writeFile(new Uint8Array(pairs.buffer, pairs.byteOffset, pairs.byteLength))
        length += pairs.length / 2
      }
      const source = new Neighbourhood(raw, length, !!as.isLooped)
      await whole([file], async ([part]) => {
        const encoder = new RunningProgram({
          file: tools.ffmpeg, folder: tools.folder,
          args: ["-v", "error", "-f", "f32le", "-ar", String(RATE), "-ac", "2", "-i", "pipe:0", "-c:a", "pcm_f32le", "-rf64", "auto", "-f", "wav", "-y", part],
        }, signal)
        let written = 0
        let nextReport = RATE
        try {
          await playAtSpeed(as, (first, count, reverse) => source.read(first, count, reverse), async pairs => {
            await encoder.give(new Uint8Array(pairs.buffer, pairs.byteOffset, pairs.byteLength))
            written += pairs.length / 2
            if (written >= nextReport) {
              share(Math.min(0.99, written / (as.lengthMs * VALUES_PER_MS)))
              nextReport += RATE
            }
          }, signal)
          await encoder.finish()
        } finally {
          await encoder.stop()
        }
      })
    } finally {
      await raw.close()
      await rm(path, { force: true })
    }
  })
}
