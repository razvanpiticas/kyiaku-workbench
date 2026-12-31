import { createHash } from "node:crypto"
import { lstat, readFile, readdir, rm, utimes } from "node:fs/promises"
import { join } from "node:path"

import { MOST_CODE_BYTES } from "@workbench/contracts"
import { writeWhole } from "@workbench/helper/whole-file"

import type { SceneFileAccess } from "../../application/editor/scene-files.ts"

const KEPT_MS = 90 * 24 * 60 * 60 * 1000
const DIGEST = /^[a-f0-9]{64}$/
const KEPT_NAME = /^[a-f0-9]{64}-[a-f0-9]{64}$/

export interface CodeSource {
  readonly account: string | undefined
  load(account: string, projectId: string, sha256: string, signal: AbortSignal): Promise<Uint8Array | undefined>
}

/** Only a project that has already read this code as this member may use a copy without asking again. */
export class SceneCodeStore implements SceneFileAccess {
  readonly #folder: string
  readonly #source: CodeSource

  constructor(folder: string, source: CodeSource) {
    this.#folder = join(folder, "scene-code")
    this.#source = source
  }

  async read(projectId: string, sha256: string, signal: AbortSignal): Promise<string | undefined> {
    signal.throwIfAborted()
    const { account } = this.#source
    if (!account || !DIGEST.test(sha256)) return undefined
    const scope = digest(JSON.stringify([account, projectId]))
    const path = join(this.#folder, scope + "-" + sha256)
    if (await kept(path, sha256, signal)) {
      const now = new Date()
      await utimes(path, now, now)
    } else {
      const bytes = await this.#source.load(account, projectId, sha256, signal)
      signal.throwIfAborted()
      if (!bytes) return undefined
      if (bytes.byteLength > MOST_CODE_BYTES || digest(bytes) !== sha256) throw new Error("Benevox answered with other code than the project names")
      await writeWhole(path, bytes)
    }
    signal.throwIfAborted()
    return account === this.#source.account ? path : undefined
  }

  /** Studio has the originals. Never touch files that don't belong to this cache. */
  async trim(): Promise<void> {
    const before = Date.now() - KEPT_MS
    const names = await readdir(this.#folder).catch((error: unknown) => {
      if (gone(error)) return []
      throw error
    })
    for (const name of names) {
      if (!KEPT_NAME.test(name)) continue
      const path = join(this.#folder, name)
      const found = await lstat(path)
      if (found.isFile() && found.mtimeMs < before) await rm(path, { force: true })
    }
  }
}

function digest(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex")
}

function gone(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

/** A broken or modified cache entry must never run as the code that was saved. */
async function kept(path: string, sha256: string, signal: AbortSignal): Promise<boolean> {
  try {
    const found = await lstat(path)
    return found.isFile() && found.size <= MOST_CODE_BYTES && digest(await readFile(path, { signal })) === sha256
  } catch (error) {
    if (gone(error)) return false
    throw error
  }
}
