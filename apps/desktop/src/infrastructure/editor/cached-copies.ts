import { readdir } from "node:fs/promises"
import { join } from "node:path"

import type { CopyFolders, CopyKind } from "../../application/editor/copies.ts"
import type { RecordingFile } from "../../application/editor/file-kinds.ts"
import type { RecordingCache } from "./recording-cache.ts"

const PART_FILE = /^(\d+)\.mkv$/

/** The parts of the copies, beside everything else that was worked out from their recording. */
export class CachedCopies implements CopyFolders {
  readonly #cache: RecordingCache

  constructor(cache: RecordingCache) {
    this.#cache = cache
  }

  folder(recording: RecordingFile, kind: CopyKind): Promise<string> {
    return this.#cache.folder(recording, `copy-${kind.toLowerCase()}`)
  }

  async made(folder: string): Promise<number[]> {
    return (await readdir(folder)).flatMap(name => PART_FILE.exec(name)?.[1] ?? []).map(Number)
  }

  /** The engine gives each part its number as its name. */
  fileOf(folder: string, part: number): string {
    return join(folder, `${part}.mkv`)
  }

  trim(): Promise<void> {
    return this.#cache.trim()
  }
}
