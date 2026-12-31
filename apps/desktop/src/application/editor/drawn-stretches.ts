import { encodingOf, type ExportOrder } from "@workbench/contracts"

import { FullDisk, type PagePort, type VideoEngine, type WrittenPart } from "./video-engine.ts"

interface DrawnStretchesParts {
  readonly pictures: Pick<ExportOrder, "width" | "height" | "frameRate" | "bitsPerSecond" | "kind" | "isHdr" | "isFullColour" | "pictures">
  readonly engine: Pick<VideoEngine, "takeEncoded" | "takePictures">
  /** How many pictures a stretch has, by its number. */
  readonly framesOf: (index: number) => number
  /** Where a stretch is written. */
  readonly fileOf: (index: number) => Promise<string>
  /** Asks the page for these stretches, in place of all that it was asked for before. None are left when it may stop. */
  readonly ask: (indexes: readonly number[], needsPictures: boolean) => void
  /** Whether every other program goes first when the engine has to encode. */
  readonly givesWay: boolean
  /** Whether the page takes only one at a time, as an older one does. Then it is asked again after each. */
  readonly takesOne: boolean
}

/** The pieces of a stretch that are being written. */
interface Intake {
  readonly stop: AbortController
  readonly written: Promise<WrittenPart>
  /** Missing when whole pictures come, which the page ends itself. */
  readonly give?: (piece: Uint8Array) => Promise<void>
  readonly end?: () => void
  /** How much of it came. */
  bytes: number
}

/** A stretch that the page drew. */
export interface DrawnPart extends WrittenPart {
  /** Something stands in it for what this computer couldn't draw, so it is good for one file alone. */
  readonly isMakeshift: boolean
}

/** A stretch that the page is asked for. */
interface Wanted {
  readonly drawn: PromiseWithResolvers<DrawnPart>
  readonly kept: Promise<void>
  intake: Intake | undefined
}

/**
 * The stretches of a film that the page draws. It encodes them on the video chip. From the first one that it can't draw or
 * encode so, or that a film can't take, it hands over whole pictures, and the engine encodes them: a film may hold both.
 */
export class DrawnStretches {
  readonly #parts: DrawnStretchesParts
  readonly #wanted = new Map<number, Wanted>()
  #needsPictures = false
  /** Programs that were stopped and may still hold a stretch's file. */
  #leaving: Promise<unknown> = Promise.resolve()

  constructor(parts: DrawnStretchesParts) {
    this.#parts = parts
    this.#needsPictures = encodingOf(parts.pictures) !== "Mp4"
  }

  /** Has the page draw stretches, beside those that it draws already. Tells each as soon as it is written, and resolves with the last one. */
  async draw(indexes: readonly number[], signal: AbortSignal, onDrawn: (index: number, drawn: DrawnPart) => Promise<void>): Promise<void> {
    signal.throwIfAborted()
    if (indexes.length === 0) return
    const wanted = indexes.map(index => {
      const drawn = Promise.withResolvers<DrawnPart>()
      const kept = drawn.promise.then(part => onDrawn(index, part))
      return [index, { drawn, kept, intake: undefined } satisfies Wanted] as const
    })
    for (const [index, one] of wanted) this.#wanted.set(index, one)
    const abort = () => { for (const [, { drawn }] of wanted) drawn.reject(signal.reason) }
    signal.addEventListener("abort", abort, { once: true })
    this.#ask()
    try {
      await Promise.all(wanted.map(([, { kept }]) => kept))
    } finally {
      signal.removeEventListener("abort", abort)
      await this.#letGo(indexes)
    }
  }

  /** Give a stretch that the page has begun time to reach the store before the film rests. */
  async finishStarted(): Promise<void> {
    const started = [...this.#wanted.values()].filter(one => one.intake !== undefined)
    await Promise.allSettled(started.map(one => one.kept))
  }

  /** The page was loaded again, so whatever it had begun is gone. */
  askAgain(): void {
    if (this.#wanted.size === 0) return
    this.#beginAnew()
    this.#ask()
  }

  /**
   * Takes pieces that the page encoded. False when they aren't wanted.
   *
   * @param at Where they begin in their stretch, in bytes: at 0 it begins anew. Missing from an older page, which sends each only once.
   */
  async take(index: number, pieces: AsyncIterable<Uint8Array>, at?: number): Promise<boolean> {
    const wanted = this.#wanted.get(index)
    if (!wanted || this.#needsPictures) return false
    if (at === 0) this.#drop(wanted)
    // What a page before this one still had under way is about a try that nobody goes on with.
    else if (at !== undefined && wanted.intake?.bytes !== at) return false
    const intake = wanted.intake ?? await this.#begin(index, wanted, (job, stop) => {
      const taker = this.#parts.engine.takeEncoded(job, stop.signal)
      return { stop, written: taker.written, give: piece => taker.give(piece), end: () => taker.end(), bytes: 0 }
    })
    if (!intake?.give) return false
    try {
      for await (const piece of pieces) {
        await intake.give(piece)
        intake.bytes += piece.length
      }
    } catch (error) {
      // It was given up while this piece was on its way.
      if (!this.#wanted.has(index)) return false
      throw error
    }
    return true
  }

  /** The way into the engine for the whole pictures of a stretch, or nothing when they aren't wanted. */
  async port(index: number): Promise<PagePort | undefined> {
    const wanted = this.#wanted.get(index)
    if (!wanted || !this.#needsPictures) return undefined
    this.#drop(wanted)
    let port: PagePort | undefined
    await this.#begin(index, wanted, (job, stop) => {
      const taker = this.#parts.engine.takePictures({ ...job, bitsPerSecond: this.#parts.pictures.bitsPerSecond, givesWay: this.#parts.givesWay }, stop.signal)
      port = taker.port
      return { stop, written: taker.written, bytes: 0 }
    })
    return port
  }

  /** The page gave all of a stretch. False when that one isn't wanted, or couldn't be written. */
  async done(index: number, isMakeshift: boolean): Promise<boolean> {
    const wanted = this.#wanted.get(index)
    const intake = wanted?.intake
    if (!wanted || !intake) return false
    intake.end?.()
    // What becomes of one that couldn't be written is decided where it was begun.
    const written = await intake.written.catch(() => undefined)
    if (!written || this.#wanted.get(index) !== wanted || wanted.intake !== intake) return false
    this.#wanted.delete(index)
    wanted.drawn.resolve({ ...written, isMakeshift })
    if (this.#parts.takesOne) this.#ask()
    return true
  }

  /** The page can't draw or encode a stretch. False when that one isn't wanted. */
  failed(index: number): boolean {
    if (!this.#wanted.has(index)) return false
    this.#fallBack(new Error("The page could not draw a stretch of the film"))
    return true
  }

  #ask(): void {
    this.#parts.ask([...this.#wanted.keys()].toSorted((one, other) => one - other), this.#needsPictures)
  }

  /** Whole pictures are the last way: what fails with them, or for want of room, fails altogether. */
  #fallBack(error: unknown): void {
    if (this.#needsPictures || error instanceof FullDisk) {
      for (const { drawn } of this.#wanted.values()) drawn.reject(error)
      return
    }
    this.#needsPictures = true
    this.#beginAnew()
    this.#ask()
  }

  /** Nothing when the stretch isn't wanted any more by the time the program before is gone: this one would never end. */
  async #begin(index: number, wanted: Wanted, begin: (job: Parameters<VideoEngine["takeEncoded"]>[0], stop: AbortController) => Intake): Promise<Intake | undefined> {
    const { pictures, framesOf, fileOf } = this.#parts
    const file = await fileOf(index)
    // Two programs can't write one file.
    await this.#leaving
    if (this.#wanted.get(index) !== wanted || wanted.intake) return undefined
    const { width, height, frameRate, kind, isHdr, isFullColour } = pictures
    const format = { width, height, frameRate, kind, isHdr, isFullColour, pictures: pictures.pictures }
    const intake = begin({ file, pictures: format, frames: framesOf(index) }, new AbortController())
    wanted.intake = intake
    intake.written.catch((error: unknown) => { if (wanted.intake === intake) this.#fallBack(error) })
    return intake
  }

  /** Every stretch that is still wanted, from its first picture on. */
  #beginAnew(): void {
    for (const [index, wanted] of this.#wanted) {
      this.#drop(wanted)
      // Whoever still waits to go on with the old try finds another one here.
      this.#wanted.set(index, { drawn: wanted.drawn, kept: wanted.kept, intake: undefined })
    }
  }

  /** Forgets stretches, and tells the page when it still draws one of them. */
  async #letGo(indexes: readonly number[]): Promise<void> {
    const left = indexes.filter(index => this.#wanted.has(index))
    for (const index of left) {
      const wanted = this.#wanted.get(index)
      this.#wanted.delete(index)
      if (wanted) this.#drop(wanted)
    }
    if (left.length > 0) this.#ask()
    await this.#leaving
  }

  #drop(wanted: Wanted): void {
    const { intake } = wanted
    wanted.intake = undefined
    if (!intake) return
    intake.stop.abort()
    this.#leaving = Promise.all([this.#leaving, intake.written.catch(() => undefined)])
  }
}
