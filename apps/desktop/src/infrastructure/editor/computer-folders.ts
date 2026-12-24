import { randomUUID } from "node:crypto"
import { access, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises"
import { basename, dirname, extname, join, parse } from "node:path"

import { renameWhenFree } from "@workbench/helper/whole-file"

import type { ComputerFolders } from "../../application/editor/export-folders.ts"
import { FileInUse, type FinishedFiles } from "../../application/editor/export-ports.ts"
import { freeBytes, nearestFolder } from "../folders.ts"

/** The product's own folder in the one for videos. */
const FIRST_FOLDER = "Benevox"
const VIDEO = ".mp4"
const [SRT, VTT] = [".srt", ".vtt"]
const ENDINGS = [VIDEO, SRT, VTT]
/** Stands before an ending until the file is whole. */
const PART = ".part"
/** What Windows says of a file that another program holds. */
const HELD: ReadonlySet<unknown> = new Set(["EPERM", "EACCES", "EBUSY"])
/** A virus scanner reads a new video before it lets go of it. */
const SCAN_WAIT_MS = 10_000
/** Between a folder and the one that holds it, as the founder reads them. */
const IN_FOLDER = "\u00A0›\u00A0"

interface SystemParts {
  /** The folder for videos that every member has. */
  readonly videos: string
  /** The computer's own window for choosing a folder. Nothing when it was closed. */
  readonly choose: () => Promise<string | undefined>
  /** Opens the folder of a file with that file picked. */
  readonly reveal: (file: string) => void
  /** Opens a file or a folder in the program that the computer has for it. Answers what went wrong, or nothing. */
  readonly open: (path: string) => Promise<string>
}

/** The founder's own folders: where finished videos go. Their paths never leave Workbench. */
export class FoundersFolders implements ComputerFolders, FinishedFiles {
  readonly #system: SystemParts
  readonly first: string

  constructor(system: SystemParts) {
    this.#system = system
    this.first = join(system.videos, FIRST_FOLDER)
  }

  choose(): Promise<string | undefined> {
    return this.#system.choose()
  }

  nameOf(path: string): string {
    // The top of a disk has no name but its letter.
    if (parse(path).root === path) return path
    return path === this.first ? `${basename(dirname(path))}${IN_FOLDER}${basename(path)}` : basename(path)
  }

  async canSave(path: string): Promise<boolean> {
    const folder = await nearestFolder(path)
    if (folder === undefined) return false
    const trial = join(folder, `.${randomUUID()}${PART}`)
    try {
      await writeFile(trial, "")
      return true
    } catch {
      return false
    } finally {
      await rm(trial, { force: true }).catch(() => undefined)
    }
  }

  async freeBytes(path: string): Promise<number | undefined> {
    const folder = await nearestFolder(path)
    // Windows doesn't say it of a folder that nobody may write into.
    return folder === undefined ? undefined : freeBytes(folder).catch(() => undefined)
  }

  async takenNames(path: string): Promise<readonly string[]> {
    const names = await readdir(path).catch(() => [])
    const taken = names.filter(name => ENDINGS.includes(extname(name).toLowerCase())).map(name => name.slice(0, -extname(name).length))
    return [...new Set(taken.filter(name => !name.endsWith(PART)))]
  }

  async makeFolder(path: string): Promise<void> {
    await mkdir(path, { recursive: true })
  }

  parts(path: string, name: string): { readonly video: string, readonly srt: string, readonly vtt: string } {
    const partOf = (ending: string) => join(path, `.${name}${PART}${ending}`)
    return { video: partOf(VIDEO), srt: partOf(SRT), vtt: partOf(VTT) }
  }

  async keep(path: string, partName: string, name: string): Promise<number> {
    const { video, srt, vtt } = this.parts(path, partName)
    const finished = join(path, name + VIDEO)
    const { size } = await stat(video)
    await renameWhenFree(video, finished, SCAN_WAIT_MS).catch(async (error: unknown) => {
      const isHeld = error instanceof Error && "code" in error && HELD.has(error.code) && await isThere(finished)
      throw isHeld ? new FileInUse(`"${name}" is open in another program`) : error
    })
    for (const [part, ending] of [[srt, SRT], [vtt, VTT]] as const) {
      const beside = join(path, name + ending)
      // Subtitles of the video that was replaced would show the wrong words.
      if (await isThere(part)) await renameWhenFree(part, beside, SCAN_WAIT_MS)
      else await rm(beside, { force: true })
    }
    return size
  }

  async removeParts(path: string, name: string): Promise<void> {
    await Promise.all(Object.values(this.parts(path, name)).map(part => rm(part, { force: true })))
  }

  async show(path: string, name: string): Promise<void> {
    const file = join(path, name + VIDEO)
    if (await isThere(file)) {
      this.#system.reveal(file)
      return
    }
    // The video was moved or deleted since. Its folder still helps to look for it.
    const problem = await this.#system.open(path)
    if (problem !== "") throw new Error("The folder of an export couldn't be opened")
  }

  async play(path: string, name: string): Promise<boolean> {
    const file = join(path, name + VIDEO)
    if (!await isThere(file)) return false
    const problem = await this.#system.open(file)
    if (problem !== "") throw new Error("No program of this computer plays a finished video")
    return true
  }
}

function isThere(file: string): Promise<boolean> {
  return access(file).then(() => true, () => false)
}
