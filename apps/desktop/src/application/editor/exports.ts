import type { Answer, ExportOrder, LinkEvent, Problem, VideoExport } from "@workbench/contracts"

import type { ExportHabits } from "./export-folders.ts"
import { ExportList, isActive } from "./export-list.ts"
import { FileInUse, type ExportStore, type FinishedFiles } from "./export-ports.ts"
import { ExportProgress } from "./export-progress.ts"
import { ExportRun } from "./export-run.ts"
import { soundOf } from "./export-sound.ts"
import { expectedBytes, largestBytes, missingBytes } from "./export-size.ts"
import type { LocalFiles } from "./local-files.ts"
import { FullDisk, type PagePort, type VideoEngine } from "./video-engine.ts"
import type { Asked as AskedVoice, VoiceCleaning } from "./voice-cleaning.ts"

interface ExportsDependencies {
  readonly store: ExportStore
  readonly files: FinishedFiles
  readonly recordings: Pick<LocalFiles, "open" | "find">
  readonly engine: Pick<VideoEngine, "takeEncoded" | "takePictures" | "finish" | "lufs">
  readonly voices: Pick<VoiceCleaning, "hold" | "whenDone">
  readonly habits: Pick<ExportHabits, "rememberExportSpeed">
  /** Where a folder is that the page was told of. */
  readonly folderAt: (id: string) => string | undefined
  readonly tell: (event: Extract<LinkEvent, { kind: "exports" | "stretch" }>) => void
  /** An export began, or one ended. */
  readonly changed: (isRunning: boolean) => void
  readonly failed: (error: unknown) => void
}

/** An export that waits or is made. */
interface Work {
  readonly order: ExportOrder
  readonly path: string
  readonly stop: AbortController
  /** Lets go of the voices that it needs clean. */
  readonly letGo: () => void
  run?: ExportRun
  readonly ended: PromiseWithResolvers<undefined>
}

/** Said when a disk filled up although the file was expected to fit. */
const LEAST_MISSING_BYTES = 10_000_000

/**
 * The exports of this computer, one after another. They need the window: closing Workbench ends them. The page draws each
 * stretch, and nothing of a file is seen in the founder's folder before all of it is whole.
 */
export class Exports {
  readonly #deps: ExportsDependencies
  readonly #list: ExportList
  readonly #work = new Map<string, Work>()
  #running: Work | undefined
  #isLeaving = false

  private constructor(deps: ExportsDependencies, list: ExportList) {
    this.#deps = deps
    this.#list = list
  }

  /** What was unfinished when Workbench ended is cancelled, and its files go. */
  static async open(deps: ExportsDependencies): Promise<Exports> {
    const list = await ExportList.open({ ...deps, changed: () => deps.changed(exports.isRunning) })
    const exports: Exports = new Exports(deps, list)
    for (const { video, path } of list.all.filter(({ video }) => isActive(video))) await exports.#clean(video.id, path, video.fileName)
    await list.cancelUnfinished()
    return exports
  }

  get isRunning(): boolean {
    return this.#work.size > 0
  }

  /** The names of what is made or waits, in one folder or in all of them. */
  underWay(path?: string): string[] {
    return this.#list.all.filter(kept => isActive(kept.video) && (path === undefined || kept.path === path)).map(({ video }) => video.fileName)
  }

  list(): VideoExport[] {
    return this.#list.videos
  }

  async start(order: ExportOrder, whoAsked: VideoExport["whoAsked"]): Promise<Answer<VideoExport>> {
    // The same order twice, as after an answer that got lost, is one export.
    if (this.#list.has(order.id)) return { ok: true, value: this.#list.video(order.id) }
    const { files, folderAt } = this.#deps
    const path = folderAt(order.folder)
    if (path === undefined || !await files.canSave(path)) return { ok: false, problem: { code: "FolderRefused" } }
    const problem = await this.#missingFile(order)
    if (problem) return { ok: false, problem }
    const missing = await this.#missing(expectedBytes(order), path)
    if (missing > 0) return { ok: false, problem: { code: "NoRoom", missingBytes: missing } }
    const cleaned = await this.#cleanedVoices(order)
    const fileName = order.whenTaken === "Replace" ? order.fileName : freeName(order.fileName, [...await files.takenNames(path), ...this.underWay(path)])
    if (this.#list.has(order.id)) return { ok: true, value: this.#list.video(order.id) }
    const video: VideoExport = {
      id: order.id, projectId: order.projectId, fileName, folder: files.nameOf(path), size: order.size, status: "Waiting", percentDone: 0,
      secondsLeft: null, tookSeconds: null, sizeBytes: expectedBytes(order), missingBytes: null, failure: null, startedAtUtc: new Date().toISOString(),
      filmVersion: order.filmVersion, whoAsked, isReported: false, isSeen: false,
    }
    // From now on, and not only once it waits for them: the founder may turn the cleaning off while its pictures are drawn.
    const held = cleaned.map(voice => this.#deps.voices.hold(...voice))
    this.#work.set(order.id, { order, path, stop: new AbortController(), letGo: () => { for (const letGo of held) letGo() }, ended: Promise.withResolvers() })
    this.#list.add({ video, path })
    this.#next()
    return { ok: true, value: this.#list.video(order.id) }
  }

  /** Answers once nothing of its file is left. One that ended already stays as it is. */
  async cancel(id: string): Promise<VideoExport> {
    const work = this.#work.get(id)
    if (work) {
      work.stop.abort(new Error("The export was cancelled"))
      if (this.#running !== work) this.#end(work, { status: "Cancelled" })
      await work.ended.promise
    }
    return this.#list.video(id)
  }

  seen(id: string): VideoExport {
    return this.#list.change(id, { isSeen: true })
  }

  /** Studio knows of it. */
  reported(id: string): VideoExport {
    return this.#list.change(id, { isReported: true })
  }

  async show(id: string): Promise<VideoExport> {
    const { video, path } = this.#list.get(id)
    await this.#deps.files.show(path, video.fileName)
    return video
  }

  async play(id: string): Promise<Answer<VideoExport>> {
    const { video, path } = this.#list.get(id)
    return await this.#deps.files.play(path, video.fileName) ? { ok: true, value: video } : { ok: false, problem: { code: "NotHere", fileName: video.fileName } }
  }

  /** Takes pieces of a stretch that the page encoded. False when they aren't wanted. */
  async take(id: string, index: number, pieces: AsyncIterable<Uint8Array>): Promise<boolean> {
    return await this.#runOf(id)?.take(index, pieces) ?? false
  }

  /** The way into the engine for the whole pictures of a stretch, or nothing when they aren't wanted. */
  async port(id: string, index: number): Promise<PagePort | undefined> {
    return this.#runOf(id)?.port(index)
  }

  /** The page gave all of a stretch, or can't. False when that one isn't wanted any more. */
  async drawn(id: string, index: number, isDrawn: boolean): Promise<boolean> {
    const run = this.#runOf(id)
    return isDrawn ? await run?.done(index) ?? false : run?.failed(index) ?? false
  }

  /** Another page came, which knows of nothing that the one before had begun. */
  pageCame(): void {
    this.#running?.run?.askAgain()
  }

  /** Workbench closes, which ends every export. */
  async dispose(): Promise<void> {
    this.#isLeaving = true
    await Promise.all([...this.#work.keys()].map(id => this.cancel(id)))
    await this.#list.saved
  }

  #next(): void {
    if (this.#running || this.#isLeaving) return
    const [work] = this.#work.values()
    if (!work) return
    this.#running = work
    void this.#make(work).then(outcome => {
      this.#running = undefined
      this.#end(work, outcome)
      this.#next()
    })
  }

  /** Makes one export to its end, whatever that is. Afterwards only a finished file is left of it. */
  async #make(work: Work): Promise<Partial<VideoExport>> {
    const { order, path, stop: { signal } } = work
    const { files, habits, failed } = this.#deps
    const { fileName } = this.#list.video(order.id)
    const lengthS = order.frames / order.frameRate
    const progress = new ExportProgress((percentDone, secondsLeft) => this.#list.progress(order.id, percentDone, secondsLeft))
    this.#list.change(order.id, { status: "Running" })
    try {
      await this.#write(work, fileName, progress)
      const { name, sizeBytes } = await this.#keep(work, fileName)
      const tookSeconds = progress.seconds
      await habits.rememberExportSpeed(lengthS / progress.workSeconds).catch(failed)
      return { status: "Completed", fileName: name, percentDone: 100, tookSeconds: Math.round(tookSeconds), sizeBytes }
    } catch (error) {
      if (signal.aborted) return { status: "Cancelled" }
      failed(error)
      await this.#clean(order.id, path, fileName)
      // The film turned out larger than films usually are, so the founder hears what is enough in any case.
      if (error instanceof FullDisk) return { status: "Failed", failure: "DiskFull", missingBytes: Math.max(LEAST_MISSING_BYTES, await this.#missing(largestBytes(order), path)) }
      return { status: "Failed", failure: await files.canSave(path) ? null : "FolderRefused" }
    } finally {
      progress.end()
      await this.#clean(order.id, path, fileName)
    }
  }

  async #write(work: Work, fileName: string, progress: ExportProgress): Promise<void> {
    const { order, path, stop: { signal } } = work
    const { store, files, engine, tell } = this.#deps
    if (await this.#missing(expectedBytes(order), path) > 0) throw new FullDisk("Another export or the founder took the room meanwhile")
    await files.makeFolder(path)
    const folder = await store.folder(order.id)
    const { video, ...subtitles } = files.parts(path, fileName)
    work.run = new ExportRun({
      order, engine,
      fileOf: index => store.stretchFile(folder, index),
      target: { video, subtitles: order.lines.length === 0 ? null : subtitles },
      sound: () => progress.waitFor(soundOf(order.sound, this.#deps, signal)),
      ask: (index, needsPictures) => tell({ kind: "stretch", exportId: order.id, index, needsPictures }),
      onShare: share => progress.reached(share),
    })
    await work.run.make(signal)
  }

  /** Gives the finished files their names. A file that is to be replaced and is open in a player stays, and the new one goes beside it. */
  async #keep({ order, path }: Work, fileName: string): Promise<{ readonly name: string, readonly sizeBytes: number }> {
    const { files } = this.#deps
    if (order.whenTaken === "Replace") {
      const sizeBytes = await files.keep(path, fileName, fileName).catch((error: unknown) => {
        if (error instanceof FileInUse) return undefined
        throw error
      })
      if (sizeBytes !== undefined) return { name: fileName, sizeBytes }
    }
    const name = freeName(fileName, await files.takenNames(path))
    return { name, sizeBytes: await files.keep(path, fileName, name) }
  }

  /** The first file of the film that isn't where it was. A page from before names only those that are heard. */
  async #missingFile({ files = [], sound }: ExportOrder): Promise<Problem | undefined> {
    const { recordings } = this.#deps
    for (const id of new Set([...files, ...sound.map(({ recording }) => recording)])) {
      if (await recordings.open(id)) continue
      const known = await recordings.find(id)
      return { code: "NotHere", ...known && { fileName: known.name } }
    }
    return undefined
  }

  /** The voices that the film wants clean, each once. */
  async #cleanedVoices({ sound }: ExportOrder): Promise<AskedVoice[]> {
    const voices = new Map<string, AskedVoice>()
    for (const { recording, track, cleaned } of sound) {
      const name = `${recording}:${track}:${cleaned}`
      if (cleaned === undefined || voices.has(name)) continue
      const file = await this.#deps.recordings.open(recording)
      if (file?.kind === "Recording") voices.set(name, [file, track, cleaned])
    }
    return [...voices.values()]
  }

  async #missing(fileBytes: number, path: string): Promise<number> {
    const { store, files } = this.#deps
    const [ownBytes, targetBytes, isSameDisk] = await Promise.all([store.freeBytes(), files.freeBytes(path), store.isOnDiskOf(path)])
    return missingBytes(fileBytes, { ownBytes, targetBytes: targetBytes ?? 0, isSameDisk })
  }

  /** What can't be removed only takes room, and the next start tries again. */
  async #clean(id: string, path: string, fileName: string): Promise<void> {
    const { store, files, failed } = this.#deps
    await Promise.all([store.removeFolder(id).catch(failed), files.removeParts(path, fileName).catch(failed)])
  }

  #end(work: Work, outcome: Partial<VideoExport>): void {
    this.#work.delete(work.order.id)
    this.#list.change(work.order.id, { secondsLeft: null, ...outcome })
    work.letGo()
    work.ended.resolve(undefined)
  }

  #runOf(id: string): ExportRun | undefined {
    return this.#running?.order.id === id ? this.#running.run : undefined
  }
}

/** A name's own number: "My video 2" is the second one of "My video". */
const NUMBERED_NAME = /^(.+) \d+$/

/**
 * A name that nothing in the folder has: "My video 2", and "My video 3" after that. Windows sees no difference between small
 * and capital letters. Benevox's page tells the founder the name by the same rule.
 */
function freeName(name: string, taken: readonly string[]): string {
  const known = new Set(taken.map(other => other.toLocaleLowerCase()))
  const isTaken = (other: string) => known.has(other.toLocaleLowerCase())
  if (!isTaken(name)) return name
  const first = NUMBERED_NAME.exec(name)?.[1]
  // The number in "Top 10" is only a part of the name, unless there is a "Top" too.
  const base = first !== undefined && isTaken(first) ? first : name
  let number = 2
  while (isTaken(`${base} ${number}`)) number += 1
  return `${base} ${number}`
}
