import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { fileUseSchema, type FileUse } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { pictureFactsSchema, recordingFactsSchema, soundFactsSchema } from "@workbench/video-engine"
import { z } from "zod"

import type { LocalFile } from "../../application/editor/file-kinds.ts"
import type { FileList } from "../../application/editor/local-files.ts"

/** Their names in the folder of the video editor. */
const RECORDINGS_FILE = "files.json"
const ADDED_FILE = "added-files.json"

const place = { id: z.uuid(), name: z.string().min(1), path: z.string().min(1), changedAtMs: z.number().nonnegative() }

/** An older Workbench reads this one as a whole and gives up on a kind it doesn't know, so it holds recordings and nothing else. */
const recordingsSchema = z.array(z.object({ ...place, kind: z.literal("Recording"), facts: recordingFactsSchema }))

/** The files of the other kinds, and what every file was last used for, the recordings among them. */
const addedSchema = z.object({
  files: z.array(z.discriminatedUnion("kind", [
    z.object({ ...place, kind: z.literal("Picture"), facts: pictureFactsSchema }),
    z.object({ ...place, kind: z.literal("Sound"), facts: soundFactsSchema }),
  ])),
  used: z.array(z.object({ id: z.uuid(), for: fileUseSchema, atMs: z.number().positive() })),
})

/** Which files of this computer belong to the video editor. The only place that holds their paths. */
export class FileListStore implements FileList {
  readonly #folder: string
  /** Read once: only this Workbench writes it. */
  #files: Promise<readonly LocalFile[]> | undefined
  /** What stands in each file since it was written here. */
  readonly #written = new Map<string, string>()

  constructor(folder: string) {
    this.#folder = folder
  }

  read(): Promise<readonly LocalFile[]> {
    this.#files ??= this.#load().catch((error: unknown) => {
      this.#files = undefined
      throw error
    })
    return this.#files
  }

  async write(files: readonly LocalFile[]): Promise<void> {
    const plain = files.map(({ usedAtMs: _used, ...file }) => file)
    const used = files.flatMap(({ id, usedAtMs = {} }) => (Object.entries(usedAtMs) as [FileUse, number][]).map(([use, atMs]) => ({ id, for: use, atMs })))
    await this.#save(RECORDINGS_FILE, plain.filter(({ kind }) => kind === "Recording"))
    await this.#save(ADDED_FILE, { files: plain.filter(({ kind }) => kind !== "Recording"), used })
    this.#files = Promise.resolve(files)
  }

  async #load(): Promise<readonly LocalFile[]> {
    const [recordings, { files, used }] = await Promise.all([this.#open(RECORDINGS_FILE, recordingsSchema, []), this.#open(ADDED_FILE, addedSchema, { files: [], used: [] })])
    return [...recordings, ...files].map(file => {
      const uses = used.filter(({ id }) => id === file.id)
      return uses.length === 0 ? file : { ...file, usedAtMs: Object.fromEntries(uses.map(use => [use.for, use.atMs])) }
    })
  }

  /** Nothing is there before the first file of its kind was added. */
  async #open<Schema extends z.ZodType>(name: string, schema: Schema, without: z.output<Schema>): Promise<z.output<Schema>> {
    const path = join(this.#folder, name)
    const text = await readFile(path, "utf8").catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      throw error
    })
    if (text === undefined) return without
    try {
      return schema.parse(JSON.parse(text))
    } catch {
      throw new Error(`The list of files in ${path} is damaged. Move that file away to start again.`)
    }
  }

  async #save(name: string, list: unknown): Promise<void> {
    const text = `${JSON.stringify(list, undefined, 2)}\n`
    if (this.#written.get(name) === text) return
    await writeWhole(join(this.#folder, name), text)
    this.#written.set(name, text)
  }
}
