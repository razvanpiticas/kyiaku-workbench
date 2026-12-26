import { COPY_PART_MS, type LinkEvent } from "@workbench/contracts"

import type { RecordingFile } from "./file-kinds.ts"
import type { VideoEngine } from "./video-engine.ts"

/** For watching, or for the export. */
export type CopyKind = Extract<LinkEvent, { kind: "copy" }>["copy"]

/** Where the parts lie on this computer. */
export interface CopyFolders {
  /** The folder of one copy, which is there from now on. */
  folder(recording: RecordingFile, kind: CopyKind): Promise<string>
  /** The parts that were made so far, in this Workbench or an earlier one. */
  made(folder: string): Promise<readonly number[]>
  fileOf(folder: string, part: number): string
  /** Makes room again after more was written. */
  trim(): Promise<void>
}

interface CopiesDependencies {
  readonly engine: Pick<VideoEngine, "copy">
  readonly folders: CopyFolders
  readonly tell: (event: Extract<LinkEvent, { kind: "copy" }>) => void
  /** True while words are written down. They go first. */
  readonly isWriting: () => boolean
  /** Something else may be copied now, or nothing is any more. */
  readonly changed: () => void
  readonly failed: (error: unknown) => void
}

/** One copy of one recording. */
interface Copy {
  readonly recording: RecordingFile
  readonly kind: CopyKind
  readonly folder: string
  readonly count: number
  readonly made: Set<number>
  /** The part that is watched now or next. The ones after it are made first. */
  from: number
  /** Whoever waits for a part, called when one was made and when no more comes. */
  readonly waiting: Set<() => void>
  fault: Error | undefined
  /** Whether somebody waited for a part: the page then has nothing else to show. */
  isAwaited: boolean
}

interface Run {
  readonly copy: Copy
  readonly stop: AbortController
  readonly givesWay: boolean
  /** The part it is at. */
  at: number
}

/** How long somebody who asked for a part is kept waiting. Then the page asks again. */
const WAIT_MS = 20_000
/** Parts that a run may still be away from the wanted one. To begin anew takes about as long. */
const NEAR_PARTS = 1
/** While words are written down this many parts, a minute, are made ahead of the watched one. */
const AHEAD_PARTS = 15
/** It begins anew only when fewer than these are left, because every beginning looks its place up in the file. */
const ENOUGH_PARTS = 8

/**
 * Copies of the recordings that a page can't read well, in parts of 4 seconds. One run at a time writes part after part,
 * from the one that is watched next to the end, and then those before it. Whoever asks for another place gets that first.
 *
 * A copy is made only while somebody needs it. Words that are written down go first: meanwhile only the next minute is made,
 * and behind every other program, unless the page waits for it because it can show nothing else.
 */
export class Copies {
  readonly #deps: CopiesDependencies
  readonly #copies = new Map<string, Promise<Copy>>()
  /** The copies that somebody needs and that aren't whole, the one that was asked for last first. */
  #wanted: Copy[] = []
  #run: Run | undefined
  #working: Promise<void> | undefined

  constructor(deps: CopiesDependencies) {
    this.#deps = deps
  }

  /** Whether something that is watched is still to be copied. */
  get isForWatching(): boolean {
    return this.#wanted.some(({ kind }) => kind === "Play")
  }

  /** Begins to make a copy, nearest a moment of the recording first. What is there already is told at once. */
  async prepare(recording: RecordingFile, kind: CopyKind, atMs: number): Promise<void> {
    const copy = await this.#open(recording, kind)
    for (const part of copy.made) this.#tell(copy, part)
    this.#want(copy, Math.min(Math.floor(atMs / COPY_PART_MS), copy.count - 1))
  }

  /** The file of a part, `NotYet` when it wasn't made in time, or nothing when the recording has no such part. */
  async part(recording: RecordingFile, kind: CopyKind, part: number): Promise<string | "NotYet" | undefined> {
    const copy = await this.#open(recording, kind)
    if (part >= copy.count) return undefined
    if (copy.made.has(part)) {
      copy.from = part
      this.goOn()
    } else {
      copy.isAwaited = true
      this.#want(copy, part)
      await isMade(copy, part)
    }
    if (copy.fault) throw copy.fault
    return copy.made.has(part) ? this.#deps.folders.fileOf(copy.folder, part) : "NotYet"
  }

  /** Nobody needs the copy of this recording any more, or any of its kind when none is named. The parts that are made stay. */
  leave(kind: CopyKind, recordingId?: string): void {
    const isLeft = (copy: Copy) => copy.kind === kind && (recordingId === undefined || copy.recording.id === recordingId)
    this.#wanted = this.#wanted.filter(copy => !isLeft(copy))
    if (this.#run && isLeft(this.#run.copy)) this.#run.stop.abort()
  }

  /** Something changed about what may be made: the words are done, or the film is watched further on. */
  goOn(): void {
    if (this.#working || !this.#next()) return
    this.#working = this.#work().finally(() => {
      this.#working = undefined
      this.#deps.changed()
      // Something may have been asked for while it ended.
      this.goOn()
    })
  }

  /** Ends once nothing is written any more. What is asked for afterwards begins anew. */
  async stop(): Promise<void> {
    this.#wanted = []
    this.#run?.stop.abort()
    await this.#working
  }

  #open(recording: RecordingFile, kind: CopyKind): Promise<Copy> {
    const key = keyOf(recording, kind)
    const known = this.#copies.get(key)
    if (known) return known
    const opened = this.#read(recording, kind)
    this.#copies.set(key, opened)
    opened.catch(() => this.#copies.delete(key))
    return opened
  }

  async #read(recording: RecordingFile, kind: CopyKind): Promise<Copy> {
    const { folders } = this.#deps
    const folder = await folders.folder(recording, kind)
    const count = Math.max(1, Math.ceil(recording.facts.lengthMs / COPY_PART_MS))
    return { recording, kind, folder, count, made: new Set(await folders.made(folder)), from: 0, waiting: new Set(), fault: undefined, isAwaited: false }
  }

  #want(copy: Copy, from: number): void {
    copy.from = from
    const next = nextMissing(copy)
    if (next === undefined) return
    this.#wanted = [copy, ...this.#wanted.filter(other => other !== copy)]
    const run = this.#run
    if (run && !(run.copy === copy && next >= run.at && next <= run.at + NEAR_PARTS && !(run.givesWay && copy.isAwaited))) run.stop.abort()
    this.#deps.changed()
    this.goOn()
  }

  /** The copy to go on with. */
  #next(): Copy | undefined {
    this.#wanted = this.#wanted.filter(copy => nextMissing(copy) !== undefined)
    return this.#deps.isWriting() ? this.#wanted.find(copy => !isAheadBy(copy, ENOUGH_PARTS)) : this.#wanted[0]
  }

  async #work(): Promise<void> {
    for (let copy = this.#next(); copy; copy = this.#next()) await this.#write(copy)
    await this.#deps.folders.trim().catch(this.#deps.failed)
  }

  /** Makes the missing parts up to the next one that is there. */
  async #write(copy: Copy): Promise<void> {
    const { recording: { path, facts }, kind, folder, count, made } = copy
    const fromPart = nextMissing(copy) ?? count
    let untilPart = fromPart + 1
    while (untilPart < count && !made.has(untilPart)) untilPart += 1
    const run: Run = { copy, stop: new AbortController(), givesWay: !copy.isAwaited, at: fromPart }
    this.#run = run
    try {
      await this.#deps.engine.copy({ path, kind, isHdr: facts.isHdr, folder, fromPart, untilPart, givesWay: run.givesWay }, part => {
        made.add(part)
        run.at = part + 1
        this.#tell(copy, part)
        for (const look of [...copy.waiting]) look()
        if (this.#deps.isWriting() && isAheadBy(copy, AHEAD_PARTS)) run.stop.abort()
      }, run.stop.signal)
    } catch (error) {
      if (run.stop.signal.aborted) return
      this.#deps.failed(error)
      this.#giveUp(copy, error instanceof Error ? error : new Error(String(error)))
    } finally {
      this.#run = undefined
    }
  }

  /** Whoever asks later begins anew. */
  #giveUp(copy: Copy, fault: Error): void {
    copy.fault = fault
    this.#wanted = this.#wanted.filter(other => other !== copy)
    this.#copies.delete(keyOf(copy.recording, copy.kind))
    for (const look of [...copy.waiting]) look()
  }

  #tell({ recording, kind }: Copy, part: number): void {
    this.#deps.tell({ kind: "copy", id: recording.id, copy: kind, part })
  }
}

/** The file may have been found at another place meanwhile, so its path belongs to the name. */
function keyOf({ path, facts }: RecordingFile, kind: CopyKind): string {
  return `${facts.fingerprint} ${kind} ${path}`
}

/** Whether the watched part and so many after it are made, or all there are. */
function isAheadBy({ made, count, from }: Copy, parts: number): boolean {
  for (let part = from; part < Math.min(from + parts, count); part += 1) if (!made.has(part)) return false
  return true
}

/** The first part from the watched one on, or else from the beginning. */
function nextMissing({ made, count, from }: Copy): number | undefined {
  const missing = (start: number, end: number) => {
    for (let part = start; part < end; part += 1) if (!made.has(part)) return part
    return undefined
  }
  return missing(from, count) ?? missing(0, from)
}

/** Resolves when the part is there, when it can't be made, and when it took too long. */
async function isMade(copy: Copy, part: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<undefined>()
  const look = () => { if (copy.made.has(part) || copy.fault) resolve(undefined) }
  const late = setTimeout(() => resolve(undefined), WAIT_MS)
  copy.waiting.add(look)
  look()
  await promise
  clearTimeout(late)
  copy.waiting.delete(look)
}
