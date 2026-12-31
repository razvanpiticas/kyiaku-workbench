import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { readFile } from "node:fs/promises"

import type { JobHears, JobNews } from "./jobs.ts"
import type { RunningProgram } from "./running-program.ts"

type Told = JobHears<"film">
type There = Extract<Told, { kind: "There" }>
type Place = Pick<There, "what" | "index">

/** The parts of a film, each as soon as it is there. Every one is read whole and compared before a byte of it is used. */
export class FilmParts {
  readonly #tell: (news: JobNews<"film">) => void
  readonly #stopped: Promise<never>
  /** Rejects when nothing takes in the file any more. */
  #broken: Promise<never> | undefined
  readonly #there = new Map<string, PromiseWithResolvers<There>>()
  /** Which of the sound's are there. A damaged one isn't, and whoever waits for it gets the one that comes, also when all come anew. */
  readonly #sounds = new Set<string>()
  /** How often all of the sound came anew. */
  #soundTry = 0
  #isSoundRead = false
  #isOutdated = false

  /** @param stopped Rejects when nobody waits for the film any more. */
  constructor(tell: (news: JobNews<"film">) => void, stopped: Promise<never>) {
    this.#tell = tell
    this.#stopped = stopped
  }

  hear(told: Told): void {
    if (told.kind === "There") {
      if (told.what === "Sound") this.#sounds.add(nameOf(told))
      this.#place(told).resolve(told)
      return
    }
    for (const name of this.#sounds) this.#there.delete(name)
    this.#sounds.clear()
    this.#soundTry += 1
    this.#isOutdated = this.#isSoundRead
  }

  /** Whether a part of the sound can be read without waiting for it. */
  isSoundHere(index: number): boolean {
    return this.#sounds.has(nameOf({ what: "Sound", index }))
  }

  /** Whether something was read since the file was begun that is another one now. */
  get isOutdated(): boolean {
    return this.#isOutdated
  }

  /** The file is begun, for the first time or anew. */
  begin(): void {
    this.#isSoundRead = this.#isOutdated = false
    this.#broken = undefined
  }

  /** ffmpeg takes in the file from now on. It may end before a part is there, such as on a full disk, and then nobody waits for that. */
  givenTo(program: Pick<RunningProgram, "ended">): void {
    this.#broken = program.ended.then(() => { throw new Error("ffmpeg ended before the film did") })
    this.#broken.catch(() => undefined)
  }

  /** The bytes of a part. One that is damaged or gone is asked for anew. */
  async read(place: Place): Promise<Buffer> {
    for (;;) {
      const there = this.#place(place)
      const { file, sha256 } = await Promise.race([there.promise, this.#stopped, ...this.#broken ? [this.#broken] : []])
      const bytes = await readFile(file).catch(() => undefined)
      // Another one is on its way.
      if (this.#there.get(nameOf(place)) !== there) continue
      if (bytes && createHash("sha256").update(bytes).digest("hex") === sha256) {
        if (place.what === "Sound") this.#isSoundRead = true
        return bytes
      }
      this.damaged(place, bytes ? "Its bytes are others than were written" : "Its file can't be read")
    }
  }

  /** Verifies a whole stretch for the join without keeping its bytes in memory. */
  async file(place: Place, signal: AbortSignal): Promise<There & { bytes: number }> {
    for (;;) {
      const there = this.#place(place)
      const part = await Promise.race([there.promise, this.#stopped])
      const hash = createHash("sha256")
      let bytes = 0
      try {
        for await (const piece of createReadStream(part.file, { signal })) {
          hash.update(piece)
          bytes += piece.length
        }
      } catch {
        signal.throwIfAborted()
        bytes = 0
      }
      if (this.#there.get(nameOf(place)) !== there) continue
      if (bytes && hash.digest("hex") === part.sha256) {
        if (place.what === "Sound") this.#isSoundRead = true
        return { ...part, bytes }
      }
      this.damaged(place, bytes ? "Its bytes are others than were written" : "Its file can't be read")
    }
  }

  /** Asks for a part anew. @param why In words that name no file. */
  damaged(place: Place, why: string): void {
    const name = nameOf(place)
    this.#there.delete(name)
    this.#sounds.delete(name)
    this.#tell({ kind: "Damaged", ...place, why, soundTry: this.#soundTry })
  }

  #place(place: Place): PromiseWithResolvers<There> {
    const name = nameOf(place)
    const known = this.#there.get(name) ?? Promise.withResolvers<There>()
    this.#there.set(name, known)
    return known
  }
}

const nameOf = ({ what, index }: Place): string => `${what} ${index}`
