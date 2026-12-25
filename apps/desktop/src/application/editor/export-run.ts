import { PICTURES_DONE_PERCENT, type ExportOrder } from "@workbench/contracts"

import type { FinishJob, PagePort, VideoEngine } from "./video-engine.ts"

/** The sound and the joining share what the pictures leave of it. */
const WHOLE = 100
const MS_PER_SECOND = 1000

interface ExportRunParts {
  readonly order: ExportOrder
  readonly engine: Pick<VideoEngine, "takeEncoded" | "takePictures" | "finish">
  /** Where a stretch is written, by its number. */
  readonly fileOf: (index: number) => string
  /** The finished files, still under other names. */
  readonly target: Pick<FinishJob, "video" | "subtitles">
  /** The sounds of the film, by the files they are in now. */
  readonly sound: () => Promise<FinishJob["sound"]>
  /** Asks the page for a stretch. */
  readonly ask: (index: number, needsPictures: boolean) => void
  /** Hears which share of 100 is done. */
  readonly onShare: (share: number) => void
}

/** The pieces of a stretch that are being written. */
interface Intake {
  readonly stop: AbortController
  readonly written: Promise<void>
  /** Missing when whole pictures come, which the page ends itself. */
  readonly give?: (piece: Uint8Array) => Promise<void>
  readonly end?: () => void
}

/** The stretch that the page draws now. */
interface Wanted {
  readonly index: number
  /** Whether the page could draw it. */
  readonly drawn: PromiseWithResolvers<boolean>
  intake: Intake | undefined
}

/**
 * Makes the file of one export: has the page draw one stretch after the other, and then the engine join them with the sound.
 * The page encodes on the video chip. When it can't, the export begins anew with whole pictures, which the engine encodes:
 * players follow only one encoder's settings in a file, so what a chip made before it failed isn't used.
 */
export class ExportRun {
  readonly #parts: ExportRunParts
  #wanted: Wanted | undefined
  #needsPictures = false
  /** Programs that were stopped and may still hold a stretch's file. */
  #leaving: Promise<unknown> = Promise.resolve()

  constructor(parts: ExportRunParts) {
    this.#parts = parts
  }

  async make(signal: AbortSignal): Promise<void> {
    const { order, fileOf, engine, target, sound, onShare } = this.#parts
    const { stretches, frames, frameRate, loudness, lines } = order
    for (let index = 0; index < stretches.length;) {
      if (await this.#draw(index, signal)) index += 1
      else if (this.#needsPictures) throw new Error("The page could not draw a stretch of the film")
      else {
        this.#needsPictures = true
        index = 0
      }
      onShare(index / stretches.length * PICTURES_DONE_PERCENT)
    }
    await engine.finish(
      { stretches: stretches.map((_, index) => fileOf(index)), ...target, lengthMs: frames / frameRate * MS_PER_SECOND, frames, sound: await sound(), loudness, lines: [...lines] },
      share => onShare(PICTURES_DONE_PERCENT + share * (WHOLE - PICTURES_DONE_PERCENT)), signal,
    )
  }

  /** The page was loaded again, so whatever it had begun is gone. */
  askAgain(): void {
    const wanted = this.#wanted
    if (!wanted) return
    this.#drop(wanted)
    // What the page before this one still had under way is about the old try, and nobody takes it any more.
    this.#wanted = { ...wanted }
    this.#parts.ask(wanted.index, this.#needsPictures)
  }

  /** Takes pieces that the page encoded. False when they aren't wanted. */
  async take(index: number, pieces: AsyncIterable<Uint8Array>): Promise<boolean> {
    const wanted = this.#asked(index)
    if (!wanted || this.#needsPictures) return false
    const intake = wanted.intake ?? await this.#begin(wanted, stop => {
      const { order, engine, fileOf } = this.#parts
      const taker = engine.takeEncoded({ file: fileOf(index), pictures: order }, stop.signal)
      return { stop, written: taker.written, give: piece => taker.give(piece), end: () => taker.end() }
    })
    if (!intake?.give) return false
    for await (const piece of pieces) await intake.give(piece)
    return true
  }

  /** The way into the engine for the whole pictures of a stretch, or nothing when they aren't wanted. */
  async port(index: number): Promise<PagePort | undefined> {
    const wanted = this.#asked(index)
    if (!wanted || !this.#needsPictures) return undefined
    this.#drop(wanted)
    let port: PagePort | undefined
    await this.#begin(wanted, stop => {
      const { order, engine, fileOf } = this.#parts
      const taker = engine.takePictures({ file: fileOf(index), pictures: order, bitsPerSecond: order.bitsPerSecond }, stop.signal)
      port = taker.port
      return { stop, written: taker.written }
    })
    return port
  }

  /** The page gave all of a stretch. False when that one isn't wanted. */
  async done(index: number): Promise<boolean> {
    const wanted = this.#asked(index)
    const intake = wanted?.intake
    if (!wanted || !intake) return false
    intake.end?.()
    // Whoever waits for the stretch hears why it couldn't be written.
    const isWritten = await intake.written.then(() => true, () => false)
    if (isWritten) wanted.drawn.resolve(true)
    return isWritten
  }

  /** The page can't draw or encode a stretch. False when that one isn't wanted. */
  failed(index: number): boolean {
    const wanted = this.#asked(index)
    wanted?.drawn.resolve(false)
    return wanted !== undefined
  }

  #asked(index: number): Wanted | undefined {
    return this.#wanted?.index === index ? this.#wanted : undefined
  }

  /** Waits until the page has drawn a stretch, or says that it can't. */
  async #draw(index: number, signal: AbortSignal): Promise<boolean> {
    signal.throwIfAborted()
    const wanted: Wanted = { index, drawn: Promise.withResolvers(), intake: undefined }
    const abort = () => wanted.drawn.reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    this.#wanted = wanted
    this.#parts.ask(index, this.#needsPictures)
    try {
      return await wanted.drawn.promise
    } finally {
      signal.removeEventListener("abort", abort)
      const last = this.#wanted
      this.#wanted = undefined
      if (last) this.#drop(last)
      await this.#leaving
    }
  }

  /** Nothing when the stretch isn't wanted any more by the time the program before is gone: this one would never end. */
  async #begin(wanted: Wanted, begin: (stop: AbortController) => Intake): Promise<Intake | undefined> {
    // Two programs can't write one file.
    await this.#leaving
    if (this.#wanted !== wanted) return undefined
    const intake = begin(new AbortController())
    wanted.intake = intake
    intake.written.catch((error: unknown) => { if (wanted.intake === intake) wanted.drawn.reject(error) })
    return intake
  }

  #drop(wanted: Wanted): void {
    const { intake } = wanted
    wanted.intake = undefined
    if (!intake) return
    intake.stop.abort()
    this.#leaving = Promise.all([this.#leaving, intake.written.catch(() => undefined)])
  }
}
