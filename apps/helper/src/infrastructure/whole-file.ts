import { randomUUID } from "node:crypto"
import { mkdir, open, rename, rm } from "node:fs/promises"
import { dirname } from "node:path"

const BUSY_WAIT_MS = 2000
const BUSY_POLL_MS = 20

/**
 * Keeps a file whole, even after a power cut: the new version replaces the old one only after it reached the disk.
 * Only this member can read it.
 */
export async function writeWhole(file: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const next = `${file}.${randomUUID()}.next`
  try {
    await writeSynced(next, content)
    await replace(next, file)
  } catch (error) {
    await rm(next, { force: true })
    throw error
  }
}

/** Windows refuses to replace a file while another program, such as a virus scanner, reads it. That passes quickly. */
async function replace(next: string, file: string): Promise<void> {
  const until = Date.now() + BUSY_WAIT_MS
  for (;;) {
    try {
      await rename(next, file)
      return
    } catch (error) {
      if (!isBusy(error) || Date.now() > until) throw error
      await new Promise(resolve => setTimeout(resolve, BUSY_POLL_MS))
    }
  }
}

function isBusy(error: unknown): boolean {
  return process.platform === "win32" && error instanceof Error && "code" in error && (error.code === "EPERM" || error.code === "EACCES" || error.code === "EBUSY")
}

async function writeSynced(path: string, content: string | Uint8Array): Promise<void> {
  const file = await open(path, "wx", 0o600)
  try {
    await file.writeFile(content)
    await file.sync()
  } finally {
    await file.close()
  }
}
