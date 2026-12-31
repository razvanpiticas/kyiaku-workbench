import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { fileUseSchema, sceneFileKindSchema, type FileUse } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { pictureFactsSchema, recordingFactsSchema, soundFactsSchema } from "@workbench/video-engine"
import { z } from "zod"

import type { LocalFile } from "../../application/editor/file-kinds.ts"
import type { FileList } from "../../application/editor/local-files.ts"

/** Their names in the folder of the video editor. */
const RECORDINGS_FILE = "files.json"
const ADDED_FILE = "added-files.json"
const SCENE_FILE = "scene-files.json"

const place = { id: z.uuid(), name: z.string().min(1), path: z.string().min(1), changedAtMs: z.number().nonnegative() }

/** An older Workbench reads this one as a whole and gives up on a kind it doesn't know, so it holds recordings and nothing else. */
const recordingsSchema = z.array(z.object({ ...place, kind: z.literal("Recording"), facts: recordingFactsSchema }))

/** The files of the other kinds, and what every file was last used for, the recordings among them. */
const oldUse = fileUseSchema.exclude(["Voice", "SceneFile"])
const usedSchema = z.object({ id: z.uuid(), for: oldUse, atMs: z.number().positive() })
const addedSchema = z.object({
  files: z.array(z.discriminatedUnion("kind", [
    z.object({ ...place, kind: z.literal("Picture"), facts: pictureFactsSchema }),
    z.object({ ...place, kind: z.literal("Sound"), facts: soundFactsSchema }),
  ])),
  used: z.array(usedSchema),
})

const scenePlace = { ...place, madeFor: z.array(z.uuid()).min(1).optional() }
const sceneFile = z.discriminatedUnion("kind", [
  z.object({ ...scenePlace, kind: z.literal("Recording"), facts: recordingFactsSchema }),
  z.object({ ...scenePlace, kind: z.literal("Picture"), facts: pictureFactsSchema }),
  z.object({ ...scenePlace, kind: z.literal("Sound"), facts: soundFactsSchema }),
  z.object({ ...scenePlace, kind: sceneFileKindSchema, facts: pictureFactsSchema }),
])
const sceneUse = usedSchema.extend({ for: fileUseSchema })
const sceneList = z.object({
  files: z.array(z.looseObject({ kind: z.string().min(1) })),
  used: z.array(z.looseObject({ for: z.string().min(1) })),
})

/** Which files of this computer belong to the video editor. The only place that holds their paths. */
export class FileListStore implements FileList {
  readonly #folder: string
  /** Read once: only this Workbench writes it. */
  #files: Promise<readonly LocalFile[]> | undefined
  /** What stands in each file since it was written here. */
  readonly #written = new Map<string, string>()
  /** Entries of a newer Workbench are left alone, even when a file is added here. */
  #later: z.infer<typeof sceneList> = { files: [], used: [] }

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
    const old = plain.filter(file => !file.madeFor && !sceneFileKindSchema.safeParse(file.kind).success)
    const oldIds = new Set(old.map(file => file.id))
    const isOld = (use: (typeof used)[number]) => oldIds.has(use.id) && oldUse.safeParse(use.for).success
    await this.#save(RECORDINGS_FILE, old.filter(({ kind }) => kind === "Recording"))
    await this.#save(ADDED_FILE, { files: old.filter(({ kind }) => kind !== "Recording"), used: used.filter(isOld) })
    await this.#save(SCENE_FILE, { files: [...plain.filter(file => !oldIds.has(file.id)), ...this.#later.files], used: [...used.filter(use => !isOld(use)), ...this.#later.used] })
    this.#files = Promise.resolve(files)
  }

  async #load(): Promise<readonly LocalFile[]> {
    const [recordings, added, scenes] = await Promise.all([this.#open(RECORDINGS_FILE, recordingsSchema, []), this.#open(ADDED_FILE, addedSchema, { files: [], used: [] }), this.#open(SCENE_FILE, sceneList, { files: [], used: [] })])
    const files: LocalFile[] = [...recordings, ...added.files]
    const used: z.infer<typeof sceneUse>[] = [...added.used]
    for (const file of scenes.files) {
      if (sceneFile.options.some(({ shape }) => shape.kind.safeParse(file.kind).success)) files.push(sceneFile.parse(file))
      else this.#later.files.push(file)
    }
    for (const use of scenes.used) {
      if (fileUseSchema.safeParse(use.for).success) used.push(sceneUse.parse(use))
      else this.#later.used.push(use)
    }
    return files.map(file => {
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
