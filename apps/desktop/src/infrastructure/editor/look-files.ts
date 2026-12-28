import { randomUUID } from "node:crypto"
import { mkdir, open, readdir, rename, rm, stat, statfs, utimes } from "node:fs/promises"
import { dirname, join, sep } from "node:path"

import type { LookFilePlace } from "../../application/editor/local-files.ts"
import { fileNameFor } from "./file-names.ts"

/** Its name in the folder of the video editor. The packages' removal hooks name it. */
const LOOKS_FOLDER = "looks"
/** Letters of the fingerprint that name a file's own folder. */
const FOLDER_NAME_LENGTH = 16
/** What a file is called whose own name no file here can have. */
const NAMELESS = "file"
/** More than this is emptied, but nothing that was used within the time below. */
const LIMIT_BYTES = 10_000_000_000
const KEPT_MS = 90 * 24 * 60 * 60 * 1000

interface LookFilesDependencies {
  /** The folder of the video editor. */
  readonly folder: string
  readonly now: () => number
  readonly limitBytes?: number
  /** What is free where the folder lies. */
  readonly freeBytes?: (folder: string) => Promise<number>
}

/**
 * Keeps the files of an organisation's looks that come from Benevox. Each lies in a folder named by its fingerprint, and is
 * there only whole: what was cut off on the way leaves nothing. The folder's own time says when the file was used last.
 */
export class LookFiles implements LookFilePlace {
  readonly #folder: string
  readonly #now: () => number
  readonly #limitBytes: number
  readonly #freeBytes: (folder: string) => Promise<number>
  /** The folders that were used in this Workbench already, so each is written down once. */
  readonly #used = new Set<string>()

  constructor({ folder, now, limitBytes = LIMIT_BYTES, freeBytes = freeAt }: LookFilesDependencies) {
    this.#folder = join(folder, LOOKS_FOLDER)
    this.#now = now
    this.#limitBytes = limitBytes
    this.#freeBytes = freeBytes
  }

  async missingFor(bytes: number): Promise<number> {
    await mkdir(this.#folder, { recursive: true })
    return Math.max(0, bytes - await this.#freeBytes(this.#folder))
  }

  async keep({ name, fingerprint, bytes }: Parameters<LookFilePlace["keep"]>[0], body: AsyncIterable<Uint8Array>): ReturnType<LookFilePlace["keep"]> {
    const folder = join(this.#folder, fingerprint.slice(0, FOLDER_NAME_LENGTH))
    const part = join(folder, `${randomUUID()}.part`)
    await mkdir(folder, { recursive: true })
    try {
      const file = await open(part, "wx")
      let written = 0
      try {
        for await (const piece of body) {
          written += piece.length
          if (written > bytes) return undefined
          await file.writeFile(piece)
        }
        await file.sync()
      } finally {
        await file.close()
      }
      if (written !== bytes) return undefined
      const path = join(folder, fileNameFor(name, NAMELESS))
      await rename(part, path)
      await this.used(path)
      return { path, takeBack: () => this.#remove(folder) }
    } finally {
      await rm(part, { force: true })
      await removeWhenEmpty(folder)
    }
  }

  holds(path: string): boolean {
    return path.startsWith(this.#folder + sep)
  }

  async used(path: string): Promise<void> {
    const folder = dirname(path)
    if (!this.holds(path) || this.#used.has(folder)) return
    this.#used.add(folder)
    const now = new Date(this.#now())
    await utimes(folder, now, now)
  }

  async trim(): Promise<void> {
    const entries = await readdir(this.#folder, { withFileTypes: true }).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
      throw error
    })
    // A system may lay a file of its own there when somebody opens the folder, as macOS does.
    const folders = await Promise.all(entries.filter(entry => entry.isDirectory()).map(async ({ name }) => {
      const folder = join(this.#folder, name)
      const sizes = await Promise.all((await readdir(folder)).map(async file => (await stat(join(folder, file))).size))
      return { folder, bytes: sizes.reduce((sum, size) => sum + size, 0), usedAtMs: (await stat(folder)).mtimeMs }
    }))
    let bytes = folders.reduce((sum, folder) => sum + folder.bytes, 0)
    for (const { folder, bytes: freed, usedAtMs } of folders.toSorted((one, other) => one.usedAtMs - other.usedAtMs)) {
      if (bytes <= this.#limitBytes || usedAtMs > this.#now() - KEPT_MS) return
      await this.#remove(folder)
      bytes -= freed
    }
  }

  async #remove(folder: string): Promise<void> {
    this.#used.delete(folder)
    await rm(folder, { recursive: true, force: true })
  }
}

async function freeAt(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder)
  return bavail * bsize
}

async function removeWhenEmpty(folder: string): Promise<void> {
  if ((await readdir(folder)).length === 0) await rm(folder, { recursive: true })
}
