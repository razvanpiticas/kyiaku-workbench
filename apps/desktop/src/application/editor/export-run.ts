import { encodingOf, FILE_ENCODINGS, type Encoding, type ExportOrder } from "@workbench/contracts"
import { z } from "zod"

import { NOTHING_COPIED, type CopySources } from "./copied-recordings.ts"
import { DrawnStretches, type DrawnPart } from "./drawn-stretches.ts"
import { ExportCheck } from "./export-check.ts"
import { ExportFault } from "./export-fault.ts"
import { copiedBytesOf, drawingOf, drawnOnce, keysOf, planOf, type PlannedStretch } from "./export-plan.ts"
import type { ExportProgress } from "./export-progress.ts"
import type { ExportSound } from "./export-sound.ts"
import { FilmSoundParts, soundFormatOf, soundPartAt, soundPartCount } from "./film-sound-parts.ts"
import { placeElsewhere, placeOf, type KeptParts, type PlacedPart } from "./kept-parts.ts"
import { orAborted } from "./or-aborted.ts"
import type { FilmJob, FilmNews, FilmPart, FilmWriting, VideoEngine } from "./video-engine.ts"

const MS_PER_SECOND = 1000
const lightSchema = z.object({ maxCll: z.int().nonnegative(), maxFall: z.int().nonnegative() })

interface ExportRunParts {
  readonly began: (index: number) => void
  readonly drew: (index: number) => void
  readonly order: ExportOrder
  /** The recordings that pictures may be taken from as they are. */
  readonly sources: CopySources
  readonly engine: Pick<VideoEngine, "takeEncoded" | "takePictures" | "soundPart" | "film" | "check">
  readonly kept: Pick<KeptParts, "find" | "unfinished" | "keep" | "forget" | "hold" | "use" | "copying" | "rememberCopying">
  /** Where a stretch and a part of the sound lie that aren't kept, by their numbers. Both go with the export. */
  readonly files: { stretch(index: number): string, sound(index: number): string, move(from: string, to: string): Promise<void> }
  /** The finished files, still under other names. */
  readonly target: Pick<FilmJob, "video" | "subtitles">
  /** The sounds of the film, by the files they are in now. Resolves once every voice in them is clean. */
  readonly sound: (signal: AbortSignal) => Promise<readonly ExportSound[]>
  /** Asks the page for stretches, in place of all that it was asked for before. */
  readonly ask: (indexes: readonly number[], needsPictures: boolean) => void
  /** Hears how much there is to make, and how much was made. */
  readonly progress: Pick<ExportProgress, "more" | "did" | "soundMayBegin">
  /** Hears that all pictures are made and nothing goes on until this resolves. */
  readonly waitFor: (sound: Promise<unknown>) => Promise<unknown>
  /** Hears of what is mended without a word to the founder. */
  readonly failed: (error: unknown) => void
}

/**
 * Makes the file of one export: out of pictures that a recording has as they should be, the stretches that are here from before,
 * and those that the page draws now. The file is written meanwhile, and the sound is made beside the pictures. Every part of it is
 * kept for the next export, a stretch only when the order says what it shows.
 */
export class ExportRun {
  readonly drawn: DrawnStretches
  readonly #parts: ExportRunParts
  readonly #plan: readonly PlannedStretch[]
  readonly #sound: FilmSoundParts
  readonly #lengthMs: number
  readonly #encoding: Encoding
  readonly #ending: "mkv" | "h264"
  readonly #sounds: number
  readonly #stop = new AbortController()
  /** A part that had to be made again couldn't be. */
  readonly #fault = Promise.withResolvers<never>()
  /** What the engine was told of each part. */
  readonly #told = new Map<string, PlacedPart>()
  #writing: FilmWriting | undefined
  /** The stretches that are taken out of recordings, by their numbers. */
  readonly #copied: Set<number>
  /** The stretches that were drawn, by their numbers. */
  readonly #made = new Set<number>()
  /** How many bytes of the parts are in the file, and how many there are once all are there. */
  #wrote = 0
  #toWrite = 0
  /** Why parts had to be made again. Each reason is told once: a run of a recording may be hundreds of stretches. */
  readonly #reasons = new Set<string>()
  /** How often all of the sound was made anew. */
  #soundTry = 0

  constructor(parts: ExportRunParts) {
    this.#parts = parts
    const { order, sources, engine, kept, files, ask } = parts
    this.#lengthMs = order.frames * MS_PER_SECOND / order.frameRate
    this.#encoding = encodingOf(order)
    this.#ending = this.#encoding === "Mp4" ? "h264" : "mkv"
    this.#sounds = FILE_ENCODINGS[this.#encoding].sound ? soundPartCount(this.#lengthMs) : 0
    this.#sound = new FilmSoundParts({ engine, kept, files, project: order.projectId })
    this.#plan = planOf(order, key => kept.find(key) !== undefined, this.#encoding === "Mp4" ? sources : NOTHING_COPIED)
    this.#copied = new Set(this.#plan.filter(({ from }) => from === "Copied").map(({ index }) => index))
    this.drawn = new DrawnStretches({
      pictures: order, engine, ask, givesWay: false, takesOne: keysOf(order) === undefined,
      framesOf: index => this.#stretch(index).frames,
      fileOf: index => {
        parts.began(index)
        const { key } = this.#stretch(index)
        return key === undefined ? Promise.resolve(files.stretch(index)) : kept.unfinished(key, this.#ending)
      },
    })
    this.#fault.promise.catch(() => undefined)
  }

  /** How many of the film's pictures were drawn for it. */
  get madeFrames(): number {
    return [...this.#made].reduce((sum, index) => sum + this.#stretch(index).uses, 0)
  }

  /** What the parts are kept by that the file was made of. */
  get keys(): readonly string[] {
    return [...this.#plan.filter(({ index }) => !this.#copied.has(index)).flatMap(({ key }) => key ?? []), ...this.#sound.keys]
  }

  /** The file is whole, or nobody wants it any more. */
  letGo(): void {
    this.#sound.letGo()
  }

  async make(cancelled: AbortSignal): Promise<void> {
    const { order: { frames, frameRate, lines }, engine, target, sound } = this.#parts
    const signal = AbortSignal.any([cancelled, this.#stop.signal])
    signal.throwIfAborted()
    const pictures = this.#plan.map(({ frames, uses, copied }) => {
      if (!copied) return { frames, uses }
      const { source: { path, index, sets }, fromPicture } = copied
      return { frames, uses, copied: { path, index, sets, fromPicture } }
    })
    const format = this.#encoding === "Mp4" ? {} : { encoding: this.#encoding }
    this.#writing = engine.film({ pictures, sounds: this.#sounds, ...target, frames, frameRate, lines, ...format }, news => this.#hear(news, signal), signal)
    const heard = this.#sounds ? sound(signal) : Promise.resolve([])
    const work = [this.#writing.written, this.#makePictures(heard, signal)]
    if (this.#sounds) work.push(this.#makeSound(heard, signal))
    try {
      await Promise.race([Promise.all(work), this.#fault.promise])
    } catch (error) {
      this.#stop.abort(error)
      // Nothing of it may still write while its files are removed.
      await Promise.allSettled(work)
      throw error
    }
  }

  /** Whether the file holds what it was made of. What made it wrong is not used again: no recording there is copied from any more, and no part there stays. */
  async isRight(signal: AbortSignal): Promise<boolean> {
    const { order: { frames, frameRate }, engine, kept, target: { video } } = this.#parts
    const check = new ExportCheck({
      plan: this.#plan,
      stretch: index => this.#told.get(nameOf({ what: "Picture", index })),
      sound: picture => {
        if (!this.#sounds) return undefined
        const { index, startsMs } = soundPartAt(picture * MS_PER_SECOND / frameRate)
        const part = this.#told.get(nameOf({ what: "Sound", index }))
        if (!part) throw new Error(`The film's sound has no part ${index}`)
        return { index, startsMs, file: part.file }
      },
    }, fingerprint => kept.copying(fingerprint) === "Right")
    const found = await engine.check({ video, frames, frameRate, places: check.places, ...this.#encoding !== "Mp4" && { encoding: this.#encoding } }, signal)
    if (found.isRight) {
      kept.rememberCopying(check.proven, "Right")
      return true
    }
    const { recordings, stretches, sounds } = check.suspects(found.places)
    kept.rememberCopying(recordings, "Wrong")
    await kept.forget([...stretches.flatMap(index => this.#stretch(index).key ?? []), ...sounds.flatMap(index => this.#sound.keys[index] ?? [])])
    return false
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
    const missing = drawnOnce(this.#plan).map(({ index }) => index)
    progress.more("Pictures", missing.reduce((sum, index) => sum + this.#pointsOf(index), 0))
    await this.drawn.draw(missing, signal, (index, written) => this.#keep(index, written))
    if (!isHeard) await waitFor(heard)
  }

  async #makeSound(heard: Promise<readonly ExportSound[]>, signal: AbortSignal): Promise<void> {
    const { order: { loudness, effects, groups, soundFromMs }, progress } = this.#parts
    const sounds = await heard
    await orAborted(progress.soundMayBegin(), signal)
    await this.#sound.make({ sounds, lengthMs: this.#lengthMs, loudness, effects, groups, soundFromMs, ...soundFormatOf(this.#encoding) }, signal, {
      more: parts => progress.more("Sound", parts),
      did: () => progress.did("Sound", 1),
      there: (index, part) => this.#there({ what: "Sound", index }, part),
      anew: () => {
        for (let index = 0; index < soundPartCount(this.#lengthMs); index += 1) this.#told.delete(nameOf({ what: "Sound", index }))
        this.#soundTry += 1
        this.#writing?.soundAnew()
      },
    })
  }

  /** A stretch was written. One in which something stands in for what couldn't be drawn goes into this file, and is kept for no other. */
  async #keep(index: number, { isMakeshift, ...written }: DrawnPart): Promise<void> {
    const { order: { projectId }, kept, files, progress } = this.#parts
    const { key } = this.#stretch(index)
    this.#made.add(index)
    this.#parts.drew(index)
    progress.did("Pictures", this.#pointsOf(index))
    if (key === undefined) {
      this.#there({ what: "Picture", index }, { ...written, file: files.stretch(index) })
      return
    }
    const made = { ...written, key, ending: this.#ending, project: projectId, about: written.light ? JSON.stringify(written.light) : "" }
    const part = isMakeshift ? await placeElsewhere(made, kept, files.stretch(index), files.move) : await placeOf(made, kept, files.stretch(index), files.move)
    // Another place with the same pictures waits for them too, unless it was told of older ones, or has them out of its recording.
    const isWaiting = (same: number) => !this.#copied.has(same) && !this.#told.has(nameOf({ what: "Picture", index: same }))
    for (const same of this.#withKey(key)) if (same === index || isWaiting(same)) this.#there({ what: "Picture", index: same }, { ...part, light: written.light })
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
  async #mend({ what, index, why, soundTry }: Extract<FilmNews, { kind: "Damaged" }>, signal: AbortSignal): Promise<void> {
    const { order: { id }, kept, progress, failed } = this.#parts
    if (!this.#reasons.has(why)) failed(new ExportFault(`${what} ${index} of the export ${id} is made anew: ${why}`))
    this.#reasons.add(why)
    if (what === "Sound") {
      // It is of a try that was too loud or too soft, and all of its parts come anew by themselves.
      if (soundTry !== this.#soundTry) return
      progress.more("Sound", 1)
      const part = await this.#sound.again(index, signal)
      progress.did("Sound", 1)
      if (soundTry === this.#soundTry) this.#there({ what, index }, part)
      return
    }
    // Its recording didn't give it. From now on it is a stretch like every other.
    this.#copied.delete(index)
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
    const light = this.#encoding === "Mp4Hdr" && part.what === "Picture" && "about" in there && typeof there.about === "string" && there.about
      ? lightSchema.parse(JSON.parse(there.about)) : there.light
    this.#writing?.there({ what: part.what, index: part.index, file: there.file, sha256: there.sha256, ...light && { light } })
    if (this.#told.size + this.#copied.size < this.#plan.length + this.#sounds) return
    const bytes = [...this.#told.values()].reduce((sum, { bytes }) => sum + bytes, 0) + [...this.#copied].reduce((sum, index) => sum + copiedBytesOf(this.#stretch(index)), 0)
    this.#parts.progress.more("Writing", bytes - this.#toWrite)
    this.#toWrite = bytes
  }

  #pointsOf(index: number): number {
    const { order: { width, height } } = this.#parts
    return drawingOf(this.#stretch(index)) * width * height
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
