import { mkdir, readFile, rename } from "node:fs/promises"
import { join } from "node:path"

import { exportOrderSchema, videoExportSchema } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"
import { z } from "zod"

import type { ExportStore, KeptExport } from "../../application/editor/export-ports.ts"
import { freeBytes, isSameDisk, removeFolder } from "../folders.ts"

/** Their names in the folder of the video editor. */
const EXPORTS_FILE = "exports.json"
const STOPPED_FILE = "stopped-exports.json"
const OTHER_FILES = "other-exports.json"
const UNFINISHED_FOLDER = "exports"

const exportsSchema = z.array(z.object({
  video: videoExportSchema, path: z.string().min(1), order: exportOrderSchema.exactOptional(), heldKeys: z.array(z.string()).exactOptional(),
}))

/** Kinds, sizes and states unknown to the released Workbench stay out of its list. */
function listOf({ video }: KeptExport): string {
  if (video.status === "Stopped") return STOPPED_FILE
  if (video.kind && video.kind !== "Mp4" || video.size === "Hd720" || video.size === "Uhd8k") return OTHER_FILES
  return EXPORTS_FILE
}

/** The exports of this computer, and what isn't kept of the one that is made, in the folder of the video editor. */
export class ExportFiles implements ExportStore {
  readonly #folder: string
  #stopped: readonly KeptExport[] = []

  /** @param folder The folder of the video editor, which is there. */
  constructor(folder: string) {
    this.#folder = folder
  }

  async read(): Promise<readonly KeptExport[]> {
    const [usual, other, stopped] = await Promise.all([this.#read(EXPORTS_FILE), this.#read(OTHER_FILES), this.#read(STOPPED_FILE)])
    this.#stopped = stopped
    const byId = new Map([...usual, ...other, ...stopped].map(kept => [kept.video.id, kept]))
    // Both orders can be present if the machine stopped after saving the replacement.
    for (const { order, video } of [...byId.values()]) {
      if (!order?.goesOn || order.goesOn === video.id) continue
      const before = byId.get(order.goesOn)?.video
      if (before?.status === "Stopped" && before.projectId === video.projectId) byId.delete(before.id)
    }
    return [...byId.values()].sort((one, other) => one.video.startedAtUtc.localeCompare(other.video.startedAtUtc))
  }

  async #read(name: string): Promise<KeptExport[]> {
    const file = join(this.#folder, name)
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
    const lists = Map.groupBy(exports, listOf)
    const stopped = lists.get(STOPPED_FILE) ?? []
    const held = new Set(stopped.map(({ video }) => video.id))
    const leaving = this.#stopped.filter(({ video }) => !held.has(video.id))
    // Keep an order in its old list until the new list is on disk, in either direction.
    if (stopped.length) await this.#write(STOPPED_FILE, [...stopped, ...leaving])
    const saved = await Promise.allSettled([EXPORTS_FILE, OTHER_FILES].map(name => this.#write(name, lists.get(name) ?? [])))
    const failed = saved.find(result => result.status === "rejected")
    if (failed) throw failed.reason
    if (leaving.length || !stopped.length) await this.#write(STOPPED_FILE, stopped)
  }

  async #write(name: string, orders: readonly KeptExport[]): Promise<void> {
    await writeWhole(join(this.#folder, name), JSON.stringify(orders, undefined, 2) + "\n")
    if (name === STOPPED_FILE) this.#stopped = orders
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
