import { mkdir, mkdtemp, open, realpath, rm, stat } from "node:fs/promises"
import { isAbsolute, join } from "node:path"

import { nativeImage } from "electron"

import type { SightFiles } from "../../application/editor/agent-sight.ts"

const START = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10)
const LAST = Uint8Array.of(0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130)
const WIDTH = 480

function local(path: string): string {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) || path.includes("\0")) throw new Error("Give an absolute path on this computer.")
  return path
}

/** Each picture gets its own name. Nobody can overwrite another file by naming an existing folder. */
export class LocalSightFiles implements SightFiles {
  readonly #folder: string

  constructor(folder: string) {
    this.#folder = join(folder, "sight")
  }

  async source(path: string): Promise<string> {
    const actual = local(await realpath(local(path)))
    if (!(await stat(actual)).isFile()) throw new Error("Give a file.")
    return actual
  }

  async temporary<T>(use: (folder: string) => Promise<T>): Promise<T> {
    await mkdir(this.#folder, { recursive: true })
    const folder = await mkdtemp(join(this.#folder, "compare-"))
    try {
      return await use(folder)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  async destination(into: string | undefined, request: string, index: number): Promise<string> {
    const folder = into === undefined ? this.#folder : local(into)
    await mkdir(folder, { recursive: true })
    return join(local(await realpath(folder)), request + "-" + String(index + 1).padStart(4, "0") + ".png")
  }

  async put(path: string, png: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<boolean> {
    const file = await open(path, "wx")
    const reader = png.getReader()
    const stop = () => { void reader.cancel() }
    let complete = false
    signal.addEventListener("abort", stop, { once: true })
    try {
      let size = 0
      let tail = Buffer.alloc(0)
      for (;;) {
        signal.throwIfAborted()
        const { done, value } = await reader.read()
        if (done) break
        for (let i = 0; i < value.length && i + size < START.length; i += 1) if (value[i] !== START[i + size]) return false
        size += value.length
        tail = Buffer.concat([tail, value.subarray(-LAST.length)]).subarray(-LAST.length)
        await file.writeFile(value)
      }
      signal.throwIfAborted()
      complete = size >= START.length + LAST.length && tail.equals(LAST)
      return complete
    } finally {
      signal.removeEventListener("abort", stop)
      await file.close()
      if (!complete) {
        await reader.cancel().catch(() => undefined)
        await rm(path, { force: true })
      }
    }
  }

  async thumbnail(path: string): Promise<Uint8Array | undefined> {
    const image = process.platform === "linux" ? nativeImage.createFromPath(path) : await nativeImage.createThumbnailFromPath(path, { width: WIDTH, height: WIDTH })
    if (image.isEmpty()) return
    const { width, height } = image.getSize()
    return Math.max(width, height) <= WIDTH ? image.toPNG() : image.resize(width >= height ? { width: WIDTH } : { height: WIDTH }).toPNG()
  }
}
