import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { heardPartSchema, type HeardPart } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { z } from "zod"

import type { HeardWords, Spoken } from "../../application/editor/transcriptions.ts"

const partsSchema = z.array(heardPartSchema)

/** Everything that was written down of one sound, as the engine told it part by part. */
export async function readHeardParts(file: string): Promise<HeardPart[]> {
  return partsSchema.parse(JSON.parse(await readFile(file, "utf8")))
}

/** The words of each sound and language in a file of their own, beside everything else that was worked out from the recording. */
export class HeardWordsStore implements HeardWords {
  readonly #folderOf: (fingerprint: string) => string

  constructor(folderOf: (fingerprint: string) => string) {
    this.#folderOf = folderOf
  }

  read(spoken: Spoken): Promise<readonly HeardPart[]> {
    return readHeardParts(this.#fileOf(spoken)).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
      throw error
    })
  }

  async write(spoken: Spoken, parts: readonly HeardPart[]): Promise<void> {
    await writeWhole(this.#fileOf(spoken), JSON.stringify(parts))
  }

  #fileOf({ fingerprint, track, language }: Spoken): string {
    return join(this.#folderOf(fingerprint), `words-${track}-${language}.json`)
  }
}
