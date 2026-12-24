import { createHash } from "node:crypto"
import { open, rm } from "node:fs/promises"

import { offline, SetupFailure, unverified } from "./failure.ts"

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

/** Whoever can reach the network. */
export interface Fetcher {
  fetch(url: string, init: { signal: AbortSignal }): Promise<Response>
}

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
