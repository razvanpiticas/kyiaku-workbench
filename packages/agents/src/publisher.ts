import { createHash, randomUUID } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, mkdtemp, open, rm, rmdir, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { denied, offline, SetupFailure, unverified } from "./failure.ts"
import type { AgentHost } from "./host.ts"

const MAX_METADATA = 4 * 1024 * 1024
/** A transfer that stays silent this long has stalled. */
const IDLE_MS = 30_000

interface Download {
  readonly url: string
  readonly file: string
  readonly digest: string
  readonly onProgress?: (fraction: number) => void
  /** The most that is saved. Taken from the answer, for the progress only, when the publisher's list doesn't name it. */
  readonly size?: number
}

type Fetcher = Pick<AgentHost, "fetch">

/** Reads a small publisher document. */
export async function fetchMetadata(host: Fetcher, url: string, signal: AbortSignal): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let size = 0
  await transfer(host, url, signal, chunk => {
    size += chunk.length
    if (size > MAX_METADATA) throw unverified(`${new URL(url).host} sent too much data.`)
    chunks.push(chunk)
    return Promise.resolve()
  })
  return Buffer.concat(chunks)
}

/** Saves a file only if its bytes match the digest. A mismatch leaves nothing behind. */
export async function downloadVerified(host: Fetcher, download: Download, signal: AbortSignal): Promise<void> {
  const hash = createHash("sha256")
  const file = await open(download.file, "wx", 0o700)
  let received = 0
  try {
    await transfer(host, download.url, signal, async (chunk, announced) => {
      hash.update(chunk)
      received += chunk.length
      if (download.size !== undefined && received > download.size) throw unverified("The download is larger than the publisher's list says.")
      await file.write(chunk)
      const size = download.size ?? announced
      if (size) download.onProgress?.(Math.min(1, received / size))
    })
  } finally {
    await file.close()
  }
  if (hash.digest("hex") !== download.digest) {
    await rm(download.file, { force: true })
    throw unverified("The download doesn't match the publisher's checksum.")
  }
}

export async function fileDigest(path: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest("hex")
}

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

async function transfer(host: Fetcher, url: string, signal: AbortSignal, consume: (chunk: Uint8Array, announced: number) => Promise<void>): Promise<void> {
  const name = new URL(url).host
  const stalled = new AbortController()
  let timer = setTimeout(() => stalled.abort(), IDLE_MS)
  try {
    const response = await host.fetch(url, { signal: AbortSignal.any([signal, stalled.signal]) })
    if (!response.ok || !response.body) throw offline(`${name} answered ${response.status}.`)
    const announced = Number(response.headers.get("content-length"))
    for await (const chunk of response.body) {
      clearTimeout(timer)
      timer = setTimeout(() => stalled.abort(), IDLE_MS)
      await consume(chunk as Uint8Array, announced)
    }
  } catch (error) {
    signal.throwIfAborted()
    if (stalled.signal.aborted) throw new SetupFailure("timeout", `Check timed out. ${name} stopped answering.`, "retry")
    if (error instanceof SetupFailure || isFileError(error)) throw error
    throw offline(`Workbench couldn't reach ${name}.`)
  } finally {
    clearTimeout(timer)
  }
}

function isFileError(error: unknown): boolean {
  return error instanceof Error && "syscall" in error && "code" in error && typeof error.code === "string" && /^E(NOSPC|ACCES|PERM|ROFS|IO)$/.test(error.code)
}
