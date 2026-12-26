import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"

import type { JobHears, JobNews } from "./jobs.ts"

type There = JobHears<"film">
type Place = Pick<There, "what" | "index">

/** The parts of a film, each as soon as it is there. Every one is read whole and compared before a byte of it is used. */
export class FilmParts {
  readonly #tell: (news: JobNews<"film">) => void
  readonly #stopped: Promise<never>
  readonly #there = new Map<string, PromiseWithResolvers<There>>()

  /** @param stopped Rejects when nobody waits for the film any more. */
  constructor(tell: (news: JobNews<"film">) => void, stopped: Promise<never>) {
    this.#tell = tell
    this.#stopped = stopped
  }

  arrived(there: There): void {
    this.#place(there).resolve(there)
  }

  /** The bytes of a part. One that is damaged or gone is asked for anew. */
  async read(place: Place): Promise<Buffer> {
    for (;;) {
      const { file, sha256 } = await Promise.race([this.#place(place).promise, this.#stopped])
      const bytes = await readFile(file).catch(() => undefined)
      if (bytes && createHash("sha256").update(bytes).digest("hex") === sha256) return bytes
      this.#there.delete(nameOf(place))
      this.#tell({ kind: "Damaged", ...place })
    }
  }

  #place(place: Place): PromiseWithResolvers<There> {
    const name = nameOf(place)
    const known = this.#there.get(name) ?? Promise.withResolvers<There>()
    this.#there.set(name, known)
    return known
  }
}

const nameOf = ({ what, index }: Place): string => `${what} ${index}`
