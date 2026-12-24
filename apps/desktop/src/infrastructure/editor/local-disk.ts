import { stat } from "node:fs/promises"
import { basename } from "node:path"

import { fingerprintOf } from "@workbench/video-engine/fingerprint"

import type { Disk } from "../../application/editor/local-files.ts"

/** Not there: no such file, a folder above it that is gone or is a file now, or a drive that was taken out. */
const GONE: ReadonlySet<unknown> = new Set(["ENOENT", "ENOTDIR", "ENODEV", "ENXIO", "EIO", "UNKNOWN"])

export const localDisk: Disk = {
  nameOf: path => basename(path),
  look: async path => {
    const found = await stat(path).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && GONE.has(error.code)) return undefined
      throw error
    })
    return found?.isFile() ? { sizeBytes: found.size, changedAtMs: found.mtimeMs } : undefined
  },
  fingerprint: fingerprintOf,
}
