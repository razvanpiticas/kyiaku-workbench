import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { denied } from "./failure.ts"
import type { AgentHost } from "./host.ts"

/** Gives the work its own folder and removes it afterwards, whatever happened. */
export async function withDownloadFolder<T>(host: AgentHost, work: (folder: string) => Promise<T>): Promise<T> {
  await mkdir(host.downloadFolder, { recursive: true, mode: 0o700 })
  const folder = await mkdtemp(join(host.downloadFolder, "install-"))
  try {
    return await work(folder)
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

/** Removes what an installation left when Workbench ended in the middle of it. Call before any installation starts. */
export async function removeLeftDownloads(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true })
}

/** Fails before any download when the publisher's installer could not write its files. */
export async function requireWritable(folder: string): Promise<void> {
  let candidate = folder
  for (;;) {
    try {
      await tryWriting(candidate)
      return
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined
      if (code === "ENOSPC") throw error
      if (code !== "ENOENT") throw denied(`Workbench can't write to ${candidate}.`)
      const parent = dirname(candidate)
      if (parent === candidate) throw denied(`Workbench can't write to ${folder}.`)
      candidate = parent
    }
  }
}

/** Windows answers a permission question without reading the folder's access list, so only a real file and folder tell. */
async function tryWriting(folder: string): Promise<void> {
  const trial = join(folder, `.workbench-${randomUUID()}`)
  await writeFile(trial, "", { flag: "wx" })
  await rm(trial)
  await mkdir(trial)
  await rmdir(trial)
}
