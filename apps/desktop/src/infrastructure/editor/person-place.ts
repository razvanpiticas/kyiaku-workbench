import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { basename, join } from "node:path"

import type { PersonPlace } from "../../application/editor/person-cutting.ts"
import type { LocalSightFiles } from "./sight-files.ts"

/** Only this process picks the folder. The name that the member sees comes from an already opened file. */
export class PersonFiles implements PersonPlace {
  readonly #folder: string
  readonly #sight: Pick<LocalSightFiles, "source">

  constructor(folder: string, sight: Pick<LocalSightFiles, "source">) {
    this.#folder = join(folder, "person", "making")
    this.#sight = sight
  }

  source(path: string): Promise<string> {
    return this.#sight.source(path)
  }

  async write<T>(name: string, make: (file: string) => Promise<T>): Promise<T> {
    if (name !== basename(name) || /[/\\:]/.test(name) || !/\.(png|webm)$/.test(name)) throw new Error("Not a cut-out file name")
    await mkdir(this.#folder, { recursive: true, mode: 0o700 })
    const folder = await mkdtemp(join(this.#folder, "job-"))
    try {
      return await make(join(folder, name))
    } finally {
      await rm(folder, { force: true, recursive: true, maxRetries: 3 })
    }
  }

  /** A stopped process could not remove the file it was still writing. */
  async trim(): Promise<void> {
    const places = await readdir(this.#folder, { withFileTypes: true }).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
      throw error
    })
    for (const entry of places) if (entry.isDirectory() && /^job-[a-zA-Z0-9]{6}$/.test(entry.name)) {
      await rm(join(this.#folder, entry.name), { force: true, recursive: true })
    }
  }
}
