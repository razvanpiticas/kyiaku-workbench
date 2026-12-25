import { access, copyFile, mkdir, readdir, rm, stat, utimes } from "node:fs/promises"
import { join } from "node:path"

import { folderSize } from "@workbench/packaging/folder-size"

import type { VideoEngine } from "../../application/editor/video-engine.ts"
import type { RecordingFile } from "../../application/editor/file-kinds.ts"
import type { Sounds } from "../../application/editor/transcriptions.ts"
import { removeFolder } from "../folders.ts"

/** Its name in the folder of the video editor. */
const CACHE_FOLDER = "cache"
const STILLS_FOLDER = "stills"
const LIMIT_BYTES = 20_000_000_000

/**
 * What was worked out from the recordings, in a folder for each fingerprint. All of it can be made again, so the longest
 * unused goes first when it takes more than 20 GB.
 */
export class RecordingCache implements Sounds {
  readonly #folder: string
  readonly #engine: VideoEngine
  /** What is being made, so that asking twice makes it once. */
  readonly #making = new Map<string, Promise<void>>()
  readonly #used = new Set<string>()

  constructor(folder: string, engine: VideoEngine) {
    this.#folder = join(folder, CACHE_FOLDER)
    this.#engine = engine
  }

  folderOf(fingerprint: string): string {
    return join(this.#folder, fingerprint)
  }

  /** The file with the loudness of one sound. */
  levels(recording: RecordingFile, track: number): Promise<string> {
    return this.#file(recording, [`levels-${track}`], file => this.#engine.writeLevels({ path: recording.path, track, file }))
  }

  /** Keeps the loudness of a sound that was measured elsewhere, unless it is there already. */
  async keepLevels(recording: RecordingFile, track: number, measured: string): Promise<void> {
    await this.#file(recording, [`levels-${track}`], file => copyFile(measured, file))
  }

  /** The same file when it was made before, which needs no recording. */
  async keptLevels(recording: RecordingFile, track: number): Promise<string | undefined> {
    const file = this.#place(recording, `levels-${track}`)
    return await isThere(file) ? file : undefined
  }

  /** The files that writing down one sound needs: how loud it is, and the sound itself, which is large. */
  async sound(recording: RecordingFile, track: number): Promise<{ readonly levels: string, readonly heard: string }> {
    const levels = this.#place(recording, `levels-${track}`)
    const heard = this.#place(recording, `sound-${track}`)
    const beside = this.#making.get(levels)
    // Whoever wants the loudness meanwhile waits for this reading in place of beginning one more.
    await this.#once(beside ? [heard] : [heard, levels], async () => {
      await beside
      const hasLevels = await isThere(levels)
      if (hasLevels && await isThere(heard)) return
      await this.#prepare(recording, heard)
      await this.#engine.writeSound({ path: recording.path, track, heard, levels: hasLevels ? null : levels })
    })
    return { levels, heard }
  }

  /** Lets go of the sound itself, once all of it is written down. */
  async dropSound(recording: RecordingFile, track: number): Promise<void> {
    await rm(this.#place(recording, `sound-${track}`), { force: true })
  }

  /** The file with a small picture of one moment. */
  still(recording: RecordingFile, atMs: number): Promise<string> {
    return this.#file(recording, [STILLS_FOLDER, `${atMs}.jpg`], file => this.#engine.writeStill({ path: recording.path, atMs, isHdr: recording.facts.isHdr, file }))
  }

  /** A folder of the recording for files that come one by one. It is there from now on. */
  async folder(recording: RecordingFile, name: string): Promise<string> {
    const folder = this.#place(recording, name)
    await mkdir(folder, { recursive: true })
    await this.#use(this.#place(recording))
    return folder
  }

  /** Makes room again. What is used in this Workbench stays. */
  async trim(): Promise<void> {
    const names = await readdir(this.#folder).catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
      throw error
    })
    const folders = await Promise.all(names.map(async name => {
      const folder = join(this.#folder, name)
      return { name, folder, bytes: await folderSize(folder), usedAtMs: (await stat(folder)).mtimeMs }
    }))
    let bytes = folders.reduce((sum, folder) => sum + folder.bytes, 0)
    for (const { name, folder, bytes: freed } of folders.toSorted((one, other) => one.usedAtMs - other.usedAtMs)) {
      if (bytes <= LIMIT_BYTES) return
      if (this.#used.has(name)) continue
      await removeFolder(folder)
      bytes -= freed
    }
  }

  async #file(recording: RecordingFile, name: readonly string[], make: (file: string) => Promise<void>): Promise<string> {
    const file = this.#place(recording, ...name)
    await this.#once([file], async () => {
      await this.#prepare(recording, file)
      if (!await isThere(file)) await make(file)
    })
    return file
  }

  #place({ facts: { fingerprint } }: RecordingFile, ...name: readonly string[]): string {
    return join(this.folderOf(fingerprint), ...name)
  }

  /** Makes files that come together, unless the first of them is being made. */
  #once([first, ...others]: readonly [string, ...string[]], make: () => Promise<void>): Promise<void> {
    const running = this.#making.get(first)
    if (running) return running
    const files = [first, ...others]
    const made = make().finally(() => { for (const file of files) this.#making.delete(file) })
    for (const file of files) this.#making.set(file, made)
    return made
  }

  async #prepare(recording: RecordingFile, file: string): Promise<void> {
    await mkdir(join(file, ".."), { recursive: true })
    await this.#use(this.#place(recording))
  }

  /** The folder's own time says when it was used last. */
  async #use(folder: string): Promise<void> {
    const name = folder.slice(this.#folder.length + 1)
    if (this.#used.has(name)) return
    this.#used.add(name)
    const now = new Date()
    await utimes(folder, now, now)
  }
}

function isThere(file: string): Promise<boolean> {
  return access(file).then(() => true, () => false)
}
