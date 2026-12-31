import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"

import { vi } from "vitest"

import type { CheckJob, FilmCheck, FilmJob, FilmNews, FilmPart, FilmWriting, SoundPartFacts, SoundPartJob, StretchJob, VideoEngine, WrittenPart } from "../../apps/desktop/src/application/editor/video-engine.ts"

const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const partOf = (bytes: Uint8Array): WrittenPart => ({ bytes: bytes.length, sha256: digestOf(bytes) })
async function write(file: string, bytes: Uint8Array): Promise<WrittenPart> {
  await writeFile(file, bytes)
  return partOf(bytes)
}

/** A busy computer takes its time. This only says when a test gives up on a state. */
const GIVES_UP_MS = 30_000
export const seen = <Found>(look: () => Found | Promise<Found>): Promise<Found> => vi.waitFor(look, GIVES_UP_MS)

/** For the tests of the exports: an engine that writes what it is given, and stops where the test says. */
export class StandInEngine implements Pick<VideoEngine, "takeEncoded" | "takePictures" | "soundPart" | "film" | "check" | "lufs"> {
  /** Every stretch that was begun: whether as whole pictures, and its file. */
  readonly begun: { readonly isWhole: boolean, readonly file: string }[] = []
  /** What the next stretch fails with. */
  fault: Error | undefined
  /** Until this resolves no file is finished. */
  finishes: PromiseWithResolvers<undefined> | undefined
  /** Until this resolves a stopped program holds its file. */
  leaves: PromiseWithResolvers<undefined> | undefined
  films: FilmJob[] = []
  /** The pictures of recordings that no film gets, by the number of the first one. */
  readonly unreadable = new Set<number>()
  /** Which places are wrong in the next films. Every later one is right. */
  readonly wrong: (readonly number[])[] = []
  checks: CheckJob[] = []
  sounds: SoundPartJob[] = []
  /** What each part of the last film's sound held. */
  heard: string[] = []
  /** Tells the last film's export something, as its writing would. */
  tell: (news: FilmNews) => void = () => undefined

  /** How loud every cleaned voice turns out. */
  lufs() {
    return Promise.resolve(-25)
  }

  takeEncoded({ file }: StretchJob, signal: AbortSignal) {
    this.begun.push({ isWhole: false, file })
    const pieces: Uint8Array[] = []
    const ended = Promise.withResolvers<undefined>()
    signal.addEventListener("abort", () => ended.reject(signal.reason as Error))
    const { fault } = this
    this.fault = undefined
    if (fault) ended.reject(fault)
    const written = ended.promise.then(() => write(file, Buffer.concat(pieces))).finally(() => this.leaves?.promise)
    written.catch(() => undefined)
    return { give: (piece: Uint8Array) => fault ? Promise.reject(fault) : Promise.resolve(void pieces.push(piece)), end: () => ended.resolve(undefined), written }
  }

  takePictures({ file }: StretchJob) {
    this.begun.push({ isWhole: true, file })
    return { port: { close: () => undefined }, written: write(file, Buffer.from("whole pictures")) }
  }

  /** Nothing is heard in any of them. */
  async soundPart(job: SoundPartJob, signal: AbortSignal): Promise<SoundPartFacts> {
    signal.throwIfAborted()
    this.sounds.push(job)
    return { ...await write(job.file, Buffer.from("sound")), energy: [], peakDb: null }
  }

  async check(job: CheckJob): Promise<FilmCheck> {
    this.checks.push(job)
    // As the real one, it needs all that it compares.
    for (const { from, sound } of job.places) await Promise.all([from.kind === "Stretch" ? readFile(from.file) : undefined, sound ? readFile(sound.file) : undefined])
    const places = this.wrong.shift()
    return places ? { isRight: false, places } : { isRight: true }
  }

  /** Puts the texts of the stretches one behind the other, as soon as each is there. Of a copied one it names the pictures. */
  film(job: FilmJob, onNews: (news: FilmNews) => void, signal: AbortSignal): FilmWriting {
    this.films.push(job)
    this.tell = onNews
    let soundTry = 0
    const told = new Set<string>()
    const there = new Map<string, PromiseWithResolvers<{ readonly file: string, readonly sha256: string }>>()
    const placeOf = ({ what, index }: FilmPart) => {
      const place = there.get(`${what} ${index}`) ?? Promise.withResolvers<{ readonly file: string, readonly sha256: string }>()
      there.set(`${what} ${index}`, place)
      return place
    }
    const stopped = Promise.withResolvers<never>()
    stopped.promise.catch(() => undefined)
    signal.addEventListener("abort", () => stopped.reject(signal.reason))
    const read = async (part: FilmPart): Promise<Buffer> => {
      const { file, sha256 } = await Promise.race([placeOf(part).promise, stopped.promise])
      const bytes = await readFile(file).catch(() => undefined)
      if (bytes && digestOf(bytes) === sha256) return bytes
      there.delete(`${part.what} ${part.index}`)
      told.delete(`${part.what} ${part.index}`)
      onNews({ kind: "Damaged", ...part, why: "Its bytes are others", soundTry })
      return read(part)
    }
    const write = async () => {
      await writeFile(job.video, "half")
      const texts: string[] = []
      let bytes = 0
      for (const [index, { copied, uses }] of job.pictures.entries()) {
        if (copied && !this.unreadable.has(copied.fromPicture)) {
          texts.push(`${copied.path} ${copied.fromPicture}+${uses}`)
          continue
        }
        if (copied) onNews({ kind: "Damaged", what: "Picture", index, why: "Its recording does not give it", soundTry })
        const stretch = await read({ what: "Picture", index })
        texts.push(stretch.toString("utf8"))
        onNews({ kind: "Wrote", bytes: bytes += stretch.length })
      }
      this.heard = []
      for (let index = 0; index < job.sounds; index += 1) this.heard.push((await read({ what: "Sound", index })).toString("utf8"))
      await Promise.race([this.finishes?.promise, stopped.promise])
      await writeFile(job.video, texts.join("|"))
      if (!job.subtitles) return
      await writeFile(job.subtitles.srt, "srt")
      await writeFile(job.subtitles.vtt, "vtt")
    }
    const written = write()
    written.catch(() => undefined)
    const isThere = (part: Parameters<FilmWriting["there"]>[0]) => {
      told.add(`${part.what} ${part.index}`)
      placeOf(part).resolve(part)
    }
    // One that is waited for stays so.
    const soundAnew = () => {
      soundTry += 1
      for (const name of [...told].filter(name => name.startsWith("Sound"))) {
        told.delete(name)
        there.delete(name)
      }
    }
    return { there: isThere, soundAnew, written }
  }
}
