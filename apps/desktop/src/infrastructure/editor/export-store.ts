import { mkdir, readFile, rename } from "node:fs/promises"
import { join } from "node:path"

import { videoExportSchema } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { z } from "zod"

import type { ExportStore, KeptExport } from "../../application/editor/export-ports.ts"
import { freeBytes, isSameDisk, removeFolder } from "../folders.ts"

/** Their names in the folder of the video editor. */
const EXPORTS_FILE = "exports.json"
const UNFINISHED_FOLDER = "exports"

const exportsSchema = z.array(z.object({ video: videoExportSchema, path: z.string().min(1) }))

/** The exports of this computer, and what isn't kept of the one that is made, in the folder of the video editor. */
export class ExportFiles implements ExportStore {
  readonly #folder: string

  /** @param folder The folder of the video editor, which is there. */
  constructor(folder: string) {
    this.#folder = folder
  }

  async read(): Promise<readonly KeptExport[]> {
    const file = join(this.#folder, EXPORTS_FILE)
    const text = await readFile(file, "utf8").catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return "[]"
      throw error
    })
    try {
      return exportsSchema.parse(JSON.parse(text))
    } catch {
      throw new Error(`The list of exports in ${file} is damaged. Move that file away to start again.`)
    }
  }

  async write(exports: readonly KeptExport[]): Promise<void> {
    await writeWhole(join(this.#folder, EXPORTS_FILE), `${JSON.stringify(exports, undefined, 2)}\n`)
  }

  async folder(id: string): Promise<string> {
    const folder = this.#unfinished(id)
    await mkdir(folder, { recursive: true })
    return folder
  }

  async removeFolder(id: string): Promise<void> {
    await removeFolder(this.#unfinished(id))
  }

  stretchFile(folder: string, index: number): string {
    return join(folder, `${index}.h264`)
  }

  soundFile(folder: string, index: number): string {
    return join(folder, `${index}.aac`)
  }

  async move(from: string, to: string): Promise<void> {
    await rename(from, to)
  }

  freeBytes(): Promise<number> {
    return freeBytes(this.#folder)
  }

  isOnDiskOf(path: string): Promise<boolean> {
    return isSameDisk(this.#folder, path)
  }

  #unfinished(id: string): string {
    return join(this.#folder, UNFINISHED_FOLDER, id)
  }
}
