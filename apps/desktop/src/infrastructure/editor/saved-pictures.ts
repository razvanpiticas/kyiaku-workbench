import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, mkdir, rm, stat } from "node:fs/promises"
import { join } from "node:path"

import type { Answer, LinkInput, LinkValue } from "@workbench/contracts"

import type { SightFiles } from "../../application/editor/agent-sight.ts"
import type { ExportFolders } from "../../application/editor/export-folders.ts"
import type { FinishedFiles } from "../../application/editor/export-ports.ts"

interface Upload {
  readonly view: object
  readonly file: string
  readonly stop: AbortController
  ready: boolean
}

/** One picture is already a PNG. A page may save only a complete upload of its own to a folder the founder chose. */
export class SavedPictures {
  readonly #uploads = new Map<string, Upload>()
  readonly #disk: Pick<SightFiles, "destination" | "put">
  readonly #folders: Pick<ExportFolders, "at">
  readonly #files: Pick<FinishedFiles, "nameOf">

  constructor(disk: Pick<SightFiles, "destination" | "put">, folders: Pick<ExportFolders, "at">, files: Pick<FinishedFiles, "nameOf">) {
    this.#disk = disk
    this.#folders = folders
    this.#files = files
  }

  async take(view: object, request: string, png: ReadableStream<Uint8Array>): Promise<boolean> {
    const file = await this.#disk.destination(undefined, randomUUID(), 0)
    if (this.#uploads.has(request)) return false
    const upload: Upload = { view, file, stop: new AbortController(), ready: false }
    this.#uploads.set(request, upload)
    try {
      upload.ready = await this.#disk.put(file, png, upload.stop.signal)
      return upload.ready
    } finally {
      if (!upload.ready && this.#uploads.get(request) === upload) this.#uploads.delete(request)
    }
  }

  async save(view: object, { request, folder, fileName }: LinkInput<"pictures.save">): Promise<Answer<LinkValue<"pictures.save">>> {
    const upload = this.#uploads.get(request)
    if (!upload?.ready || upload.view !== view) return { ok: false, problem: { code: "NotHere" } }
    const path = this.#folders.at(folder)
    if (!path) return { ok: false, problem: { code: "FolderRefused" } }
    this.#uploads.delete(request)
    try {
      await mkdir(path, { recursive: true })
      const sizeBytes = (await stat(upload.file)).size
      for (let n = 1; ; n++) {
        const name = fileName + (n === 1 ? "" : " " + n) + ".png"
        try {
          await copyFile(upload.file, join(path, name), constants.COPYFILE_EXCL)
          return { ok: true, value: { fileName: name, folder: this.#files.nameOf(path), sizeBytes } }
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error
        }
      }
    } catch (error) {
      return { ok: false, problem: { code: error instanceof Error && "code" in error && error.code === "ENOSPC" ? "NoRoom" : "FolderRefused" } }
    } finally {
      await rm(upload.file, { force: true })
    }
  }

  left(view: object): void {
    for (const [request, upload] of this.#uploads) if (upload.view === view) {
      this.#uploads.delete(request)
      upload.stop.abort()
      if (upload.ready) void rm(upload.file, { force: true }).catch(() => undefined)
    }
  }
}
