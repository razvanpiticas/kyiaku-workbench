import { readFile } from "node:fs/promises"

import { BrokenRecording } from "./broken-recording.ts"
import { RecordingReader, unitsBehindLengths, type FlvPicture } from "./flv-reader.ts"
import { CAN_BEGIN, CAN_END, heldBackIn, MOST_HELD_BACK, readPictureIndex, setsIn, type PictureIndex, type RecordingSets } from "./picture-index.ts"
import type { Tools } from "./tools.ts"

/** Reading on over more than this takes longer than beginning anew behind it. */
const MOST_SKIPPED_MS = 30_000

/** A recording that a film copies pictures from. */
export interface CopiedFile {
  readonly path: string
  /** What `writePictureIndex` wrote of it. */
  readonly index: string
  readonly sets: string
}

/** One picture as the recording holds it. */
export interface CopiedPicture {
  readonly units: readonly Buffer[]
  /** Which picture of the recording it is, in the order they are shown. */
  readonly place: number
  /** What it takes there. */
  readonly bytes: number
}

/** Where one reading of the recording stands. */
interface Pass {
  readonly reader: RecordingReader
  /** The picture that it gave last. */
  place: number
}

/** Takes runs of encoded pictures out of a recording, with as few readings of it as it can: a new one begins only where the film goes back, or far ahead. */
export class RecordingPass {
  readonly #path: string
  readonly #tools: Tools
  readonly #signal: AbortSignal
  readonly #index: PictureIndex
  readonly sets: RecordingSets
  #pass: Pass | undefined

  private constructor({ path }: CopiedFile, index: PictureIndex, sets: RecordingSets, tools: Tools, signal: AbortSignal) {
    this.#path = path
    this.#index = index
    this.sets = sets
    this.#tools = tools
    this.#signal = signal
  }

  static async open(file: CopiedFile, tools: Tools, signal: AbortSignal): Promise<RecordingPass> {
    const [index, described] = await Promise.all([readPictureIndex(file.index), readFile(file.sets)])
    const sets = setsIn(described)
    if (!sets) throw new Error("The sets of a recording were written down wrong")
    return new RecordingPass(file, index, sets, tools, signal)
  }

  /** How many later pictures are decoded before one of its own is shown, at most. */
  get heldBack(): number {
    return this.#index.marks.reduce((most, marks) => Math.max(most, heldBackIn(marks)), 0)
  }

  /** A run of its pictures, in the order they are decoded. It has to begin and end where the index allows that. */
  async *pictures(from: number, count: number): AsyncGenerator<CopiedPicture, void> {
    const { timesMs, marks } = this.#index
    const last = from + count - 1
    if (((marks[from] ?? 0) & CAN_BEGIN) === 0 || ((marks[last] ?? 0) & CAN_END) === 0) throw new Error(`The pictures ${from} to ${last} of a recording can't be taken out alone`)
    const fromMs = timesMs[from] ?? 0
    const isAhead = this.#pass !== undefined && this.#pass.place < from && fromMs - (timesMs[this.#pass.place] ?? 0) <= MOST_SKIPPED_MS
    let picture = isAhead ? await this.#find(from) : undefined
    if (!picture) {
      await this.#beginAnew(fromMs)
      picture = await this.#find(from)
    }
    if (!picture) {
      // Not every file is found through by its own list of whole pictures.
      await this.#beginAnew(undefined)
      picture = await this.#find(from)
    }
    for (let left = count; left > 0; left -= 1) {
      const place = picture && this.#placeOf(picture)
      if (!picture || place === undefined) throw new BrokenRecording(`A recording ends before all of its pictures ${from} to ${last} came`)
      if (place < from || place > last) throw new BrokenRecording(`Picture ${place} of a recording came in place of one from ${from} to ${last}`)
      yield { units: unitsBehindLengths(picture.units, this.sets.lengthBytes), place, bytes: picture.units.length }
      if (left > 1) picture = await this.#next()
    }
  }

  async stop(): Promise<void> {
    const pass = this.#pass
    this.#pass = undefined
    await pass?.reader.stop()
  }

  async #beginAnew(fromMs: number | undefined): Promise<void> {
    await this.stop()
    this.#pass = { reader: new RecordingReader(this.#path, this.#tools, this.#signal, fromMs), place: -1 }
  }

  /** Reads on up to a picture. Nothing when the reading began behind it. */
  async #find(wanted: number): Promise<FlvPicture | undefined> {
    for (let picture = await this.#next(); picture; picture = await this.#next()) {
      const place = this.#placeOf(picture)
      if (place === wanted) return picture
      if (place > wanted + MOST_HELD_BACK) return undefined
    }
    return undefined
  }

  async #next(): Promise<FlvPicture | undefined> {
    const pass = this.#pass
    if (!pass) return undefined
    for (let tag = await pass.reader.next(); tag; tag = await pass.reader.next()) {
      if (tag.kind === "Head") continue
      pass.place = Math.max(pass.place, this.#placeOf(tag))
      return tag
    }
    return undefined
  }

  #placeOf({ atMs }: FlvPicture): number {
    const { timesMs } = this.#index
    let [low, high] = [0, timesMs.length - 1]
    while (low < high) {
      const middle = (low + high) >> 1
      if ((timesMs[middle] ?? 0) < atMs) low = middle + 1
      else high = middle
    }
    if (timesMs[low] !== atMs) throw new BrokenRecording("A recording has a picture that its index doesn't know")
    return low
  }
}
