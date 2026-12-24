import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { writeWhole } from "@workbench/helper/whole-file"
import { recordingFactsSchema } from "@workbench/video-engine"
import { z } from "zod"

import type { FileList, LocalFile } from "../../application/editor/local-files.ts"

/** Its name in the folder of the video editor. */
const FILES_FILE = "files.json"

const filesSchema = z.array(z.object({
  id: z.uuid(),
  kind: z.literal("Recording"),
  name: z.string().min(1),
  path: z.string().min(1),
  changedAtMs: z.number().nonnegative(),
  facts: recordingFactsSchema,
}))

/** Which files of this computer belong to the video editor. The only place that holds their paths. */
export class FileListStore implements FileList {
  readonly #file: string
  /** Read once: only this Workbench writes it. */
  #files: Promise<readonly LocalFile[]> | undefined

  constructor(folder: string) {
    this.#file = join(folder, FILES_FILE)
  }

  read(): Promise<readonly LocalFile[]> {
    this.#files ??= this.#load().catch((error: unknown) => {
      this.#files = undefined
      throw error
    })
    return this.#files
  }

  async write(files: readonly LocalFile[]): Promise<void> {
    await writeWhole(this.#file, `${JSON.stringify(files, undefined, 2)}\n`)
    this.#files = Promise.resolve(files)
  }

  async #load(): Promise<readonly LocalFile[]> {
    const text = await readFile(this.#file, "utf8").catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return "[]"
      throw error
    })
    try {
      return filesSchema.parse(JSON.parse(text))
    } catch {
      throw new Error(`The list of recordings in ${this.#file} is damaged. Move that file away to start again.`)
    }
  }
}
