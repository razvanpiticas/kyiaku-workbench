import type { ExportOrder } from "@workbench/contracts"

import { DrawnStretches } from "./drawn-stretches.ts"
import { keysOf, planOf, type PlannedStretch } from "./export-plan.ts"
import type { ExportProgress } from "./export-progress.ts"
import type { ExportSound } from "./export-sound.ts"
import { FilmSoundParts, soundPartCount } from "./film-sound-parts.ts"
import { placeOf, type KeptParts, type PlacedPart } from "./kept-parts.ts"
import type { FilmJob, FilmNews, FilmPart, FilmWriting, VideoEngine, WrittenPart } from "./video-engine.ts"

const MS_PER_SECOND = 1000

interface ExportRunParts {
  readonly order: ExportOrder
  readonly engine: Pick<VideoEngine, "takeEncoded" | "takePictures" | "soundPart" | "film">
  readonly kept: Pick<KeptParts, "find" | "unfinished" | "keep" | "forget" | "hold" | "use">
  /** Where a stretch and a part of the sound lie that aren't kept, by their numbers. Both go with the export. */
  readonly files: { stretch(index: number): string, sound(index: number): string, move(from: string, to: string): Promise<void> }
  /** The finished files, still under other names. */
  readonly target: Pick<FilmJob, "video" | "subtitles">
  /** The sounds of the film, by the files they are in now. Resolves once every voice in them is clean. */
  readonly sound: (signal: AbortSignal) => Promise<readonly ExportSound[]>
  /** Asks the page for stretches, in place of all that it was asked for before. */
  readonly ask: (indexes: readonly number[], needsPictures: boolean) => void
  /** Hears how much there is to make, and how much was made. */
  readonly progress: Pick<ExportProgress, "more" | "did">
  /** Hears that all pictures are made and nothing goes on until this resolves. */
  readonly waitFor: (sound: Promise<unknown>) => Promise<unknown>
}

/**
 * Makes the file of one export: out of the stretches that are here from before, and those that the page draws now. The file is
 * written meanwhile, and the sound is made beside the pictures. Every part of it is kept for the next export, a stretch only when
 * the order says what it shows.
 */
export class ExportRun {
  readonly drawn: DrawnStretches
  readonly #parts: ExportRunParts
  readonly #plan: readonly PlannedStretch[]
  readonly #sound: FilmSoundParts
  readonly #lengthMs: number
  readonly #stop = new AbortController()
  /** A part that had to be made again couldn't be. */
  readonly #fault = Promise.withResolvers<never>()
  /** What the engine was told of each part. */
  readonly #told = new Map<string, PlacedPart>()
  #writing: FilmWriting | undefined
  /** The stretches that were drawn, by their numbers. */
  readonly #made = new Set<number>()
  /** How many bytes of the parts are in the file, and how many there are once all are there. */
  #wrote = 0
  #toWrite = 0

  constructor(parts: ExportRunParts) {
    this.#parts = parts
    const { order, engine, kept, files, ask } = parts
    this.#lengthMs = order.frames * MS_PER_SECOND / order.frameRate
    this.#sound = new FilmSoundParts({ engine, kept, files, project: order.projectId })
    this.#plan = planOf(order, key => kept.find(key) !== undefined)
    this.drawn = new DrawnStretches({
      pictures: order, engine, ask, takesOne: keysOf(order) === undefined,
      framesOf: index => this.#stretch(index).frames,
      fileOf: index => {
        const { key } = this.#stretch(index)
        return key === undefined ? Promise.resolve(files.stretch(index)) : kept.unfinished(key, "h264")
      },
    })
    this.#fault.promise.catch(() => undefined)
  }

  /** How many of the film's pictures were drawn for it. */
  get madeFrames(): number {
    return [...this.#made].reduce((sum, index) => sum + this.#stretch(index).uses, 0)
  }

  /** What the parts of its sound are kept by. */
  get soundKeys(): readonly string[] {
    return this.#sound.keys
  }

  /** The file is whole, or nobody wants it any more. */
  letGo(): void {
    this.#sound.letGo()
  }

  async make(cancelled: AbortSignal): Promise<void> {
    const { order: { frames, frameRate, lines }, engine, target, sound } = this.#parts
    const signal = AbortSignal.any([cancelled, this.#stop.signal])
    signal.throwIfAborted()
    const pictures = this.#plan.map(({ frames, uses }) => ({ frames, uses }))
    this.#writing = engine.film({ pictures, sounds: soundPartCount(this.#lengthMs), ...target, frames, frameRate, lines }, news => this.#hear(news, signal), signal)
    const heard = sound(signal)
    const work = [this.#writing.written, this.#makePictures(heard, signal), this.#makeSound(heard, signal)]
    try {
      await Promise.race([Promise.all(work), this.#fault.promise])
    } catch (error) {
      this.#stop.abort(error)
      // Nothing of it may still write while its files are removed.
      await Promise.allSettled(work)
      throw error
    }
  }

  /** @param heard Resolves once every voice is clean. */
  async #makePictures(heard: Promise<unknown>, signal: AbortSignal): Promise<void> {
    const { kept, waitFor, progress } = this.#parts
    let isHeard = false
    // Whoever makes the sound hears of a fault.
    heard.then(() => { isHeard = true }, () => undefined)
    for (const { from, index, key } of this.#plan) {
      const part = from === "Kept" && key !== undefined ? kept.find(key) : undefined
      if (part) this.#there({ what: "Picture", index }, part)
    }
    // The same pictures twice in one film are drawn once.
    const missing = this.#plan.filter(({ from, index, key }) => from === "Drawn" && (key === undefined || this.#withKey(key)[0] === index)).map(({ index }) => index)
    progress.more("Pictures", missing.reduce((sum, index) => sum + this.#pointsOf(index), 0))
    await this.drawn.draw(missing, signal, (index, written) => this.#keep(index, written))
    if (!isHeard) await waitFor(heard)
  }

  async #makeSound(heard: Promise<readonly ExportSound[]>, signal: AbortSignal): Promise<void> {
    const { order: { loudness }, progress } = this.#parts
    const work = { more: (parts: number) => progress.more("Sound", parts), did: () => progress.did("Sound", 1) }
    const made = await this.#sound.make({ sounds: await heard, lengthMs: this.#lengthMs, loudness }, signal, work)
    for (const [index, part] of made.entries()) this.#there({ what: "Sound", index }, part)
  }

  /** A stretch was written. */
  async #keep(index: number, written: WrittenPart): Promise<void> {
    const { order: { projectId }, kept, files, progress } = this.#parts
    const { key } = this.#stretch(index)
    this.#made.add(index)
    progress.did("Pictures", this.#pointsOf(index))
    if (key === undefined) {
      this.#there({ what: "Picture", index }, { ...written, file: files.stretch(index) })
      return
    }
    const part = await placeOf({ ...written, key, ending: "h264", project: projectId, about: "" }, kept, files.stretch(index), files.move)
    // Another place with the same pictures waits for them too, unless it was told of older ones.
    for (const same of this.#withKey(key)) if (same === index || !this.#told.has(nameOf({ what: "Picture", index: same }))) this.#there({ what: "Picture", index: same }, part)
  }

  #hear(news: FilmNews, signal: AbortSignal): void {
    if (news.kind === "Wrote") {
      this.#parts.progress.did("Writing", news.bytes - this.#wrote)
      this.#wrote = news.bytes
      return
    }
    this.#mend(news, signal).catch(this.#fault.reject)
  }

  /** Makes a damaged part again. */
  async #mend({ what, index }: FilmPart, signal: AbortSignal): Promise<void> {
    const { kept, progress } = this.#parts
    if (what === "Sound") {
      progress.more("Sound", 1)
      const part = await this.#sound.again(index, signal)
      progress.did("Sound", 1)
      this.#there({ what, index }, part)
      return
    }
    const { key } = this.#stretch(index)
    const now = key === undefined ? undefined : kept.find(key)
    // It stands twice in the film, and was made again for the other place.
    if (now && now.sha256 !== this.#told.get(nameOf({ what, index }))?.sha256) {
      this.#there({ what, index }, now)
      return
    }
    if (key !== undefined) await kept.forget([key])
    progress.more("Pictures", this.#pointsOf(index))
    await this.drawn.draw([index], signal, (again, written) => this.#keep(again, written))
  }

  #there(part: FilmPart, there: PlacedPart): void {
    this.#told.set(nameOf(part), there)
    this.#writing?.there({ what: part.what, index: part.index, file: there.file, sha256: there.sha256 })
    if (this.#told.size < this.#plan.length + soundPartCount(this.#lengthMs)) return
    const bytes = [...this.#told.values()].reduce((sum, { bytes }) => sum + bytes, 0)
    this.#parts.progress.more("Writing", bytes - this.#toWrite)
    this.#toWrite = bytes
  }

  #pointsOf(index: number): number {
    const { order: { width, height } } = this.#parts
    return this.#stretch(index).frames * width * height
  }

  #stretch(index: number): PlannedStretch {
    const planned = this.#plan[index]
    if (!planned) throw new Error(`The film has no stretch ${index}`)
    return planned
  }

  #withKey(key: string): number[] {
    return this.#plan.filter(planned => planned.key === key).map(({ index }) => index)
  }
}

const nameOf = ({ what, index }: FilmPart): string => `${what} ${index}`
