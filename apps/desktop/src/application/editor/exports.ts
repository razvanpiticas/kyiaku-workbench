import type { Answer, ExportOrder, LinkEvent, LinkInput, LinkValue, Problem, VideoExport } from "@workbench/contracts"

import type { CopiedRecordings } from "./copied-recordings.ts"
import type { DrawnStretches } from "./drawn-stretches.ts"
import { ExportList, isActive } from "./export-list.ts"
import { CameOutWrong, ExportMaking, type ExportMakingDependencies } from "./export-making.ts"
import { ExportNeeds } from "./export-needs.ts"
import type { ExportPace } from "./export-pace.ts"
import { keysOf } from "./export-plan.ts"
import { FileInUse } from "./export-ports.ts"
import { cleanedVoicesOf } from "./export-sound.ts"
import type { KeptParts } from "./kept-parts.ts"
import type { LocalFiles } from "./local-files.ts"
import { FullDisk, type PagePort } from "./video-engine.ts"
import type { Asked as AskedVoice, VoiceCleaning } from "./voice-cleaning.ts"

interface ExportsDependencies extends ExportMakingDependencies {
  readonly recordings: Pick<LocalFiles, "open" | "find">
  readonly kept: ExportMakingDependencies["kept"] & Pick<KeptParts, "open" | "isWhole" | "canGiveWay">
  readonly copied: Pick<CopiedRecordings, "of">
  readonly voices: ExportMakingDependencies["voices"] & Pick<VoiceCleaning, "hold">
  readonly pace: ExportMakingDependencies["pace"] & Pick<ExportPace, "open">
  /** Where a folder is that the page was told of. */
  readonly folderAt: (id: string) => string | undefined
  readonly tell: (event: Extract<LinkEvent, { kind: "exports" | "stretch" | "stretches" }>) => void
  /** An export began, or one ended. */
  readonly changed: (isRunning: boolean) => void
  /** Resolves once nobody else has the page draw, or writes a part. */
  readonly makeWay: () => Promise<void>
}

/** An export that waits or is made. */
interface ExportWork {
  readonly order: ExportOrder
  readonly path: string
  readonly stop: AbortController
  /** The voices that it needs clean. */
  readonly cleaned: readonly AskedVoice[]
  /** Lets go of them. */
  readonly letGo: () => void
  making?: ExportMaking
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
  readonly #needs: ExportNeeds
  readonly #work = new Map<string, ExportWork>()
  #running: ExportWork | undefined
  #isLeaving = false

  private constructor(deps: ExportsDependencies, list: ExportList) {
    this.#deps = deps
    this.#list = list
    this.#needs = new ExportNeeds(deps)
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

  /** How long an export of this film would take, how large its file gets, and what room it needs. */
  async estimate({ lastExport, ...asked }: LinkInput<"exports.estimate">): Promise<Answer<LinkValue<"exports.estimate">>> {
    const { folderAt, kept, pace } = this.#deps
    const path = folderAt(asked.folder)
    if (path === undefined) return { ok: false, problem: { code: "FolderRefused" } }
    const problem = await this.#missingFile(asked)
    if (problem) return { ok: false, problem }
    await pace.open()
    const need = await this.#needs.of(asked)
    const { neededBytes, freeBytes } = await this.#needs.roomFor(need, path)
    const isLastKept = lastExport !== null && kept.isWhole(lastExport)
    return { ok: true, value: { seconds: pace.secondsFor(need.work), sizeBytes: need.sizes.fileBytes, neededBytes, freeBytes, framesToDraw: need.framesToDraw, isLastKept } }
  }

  async start(order: ExportOrder, whoAsked: VideoExport["whoAsked"]): Promise<Answer<VideoExport>> {
    // The same order twice, as after an answer that got lost, is one export.
    if (this.#list.has(order.id)) return { ok: true, value: this.#list.video(order.id) }
    const { files, folderAt } = this.#deps
    const path = folderAt(order.folder)
    if (path === undefined || !await files.canSave(path)) return { ok: false, problem: { code: "FolderRefused" } }
    const problem = await this.#missingFile(order)
    if (problem) return { ok: false, problem }
    const need = await this.#needs.of(order)
    const { missingBytes } = await this.#needs.roomFor(need, path)
    if (missingBytes > 0) return { ok: false, problem: { code: "NoRoom", missingBytes } }
    const cleaned = await cleanedVoicesOf(order.sound, this.#deps.recordings)
    const fileName = order.whenTaken === "Replace" ? order.fileName : freeName(order.fileName, [...await files.takenNames(path), ...this.underWay(path)])
    if (this.#list.has(order.id)) return { ok: true, value: this.#list.video(order.id) }
    const video: VideoExport = {
      id: order.id, projectId: order.projectId, fileName, folder: files.nameOf(path), size: order.size, status: "Waiting", percentDone: 0,
      secondsLeft: null, tookSeconds: null, sizeBytes: need.sizes.fileBytes, missingBytes: null, failure: null, startedAtUtc: new Date().toISOString(),
      filmVersion: order.filmVersion, whoAsked, isReported: false, isSeen: false, ...order.changedSeconds !== undefined && { changedSeconds: order.changedSeconds },
      // Without it a page goes by the share.
      ...keysOf(order) && { waitsFor: null },
    }
    // From now on, and not only once it waits for them: the founder may turn the cleaning off while its pictures are drawn.
    const held = cleaned.map(voice => this.#deps.voices.hold(...voice))
    this.#work.set(order.id, { order, path, cleaned, stop: new AbortController(), letGo: () => { for (const letGo of held) letGo() }, ended: Promise.withResolvers() })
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

  /** A project was deleted: its finished files stay where they are, and nobody asks about them any more. */
  leave(projectId: string): void {
    this.#list.leave(projectId)
  }

  /** Takes pieces of a stretch that the page encoded. False when they aren't wanted. @param at Where they begin in it. An older page doesn't say. */
  async take(id: string, index: number, pieces: AsyncIterable<Uint8Array>, at?: number): Promise<boolean> {
    return await this.#drawnFor(id)?.take(index, pieces, at) ?? false
  }

  /** The way into the engine for the whole pictures of a stretch, or nothing when they aren't wanted. */
  async port(id: string, index: number): Promise<PagePort | undefined> {
    return this.#drawnFor(id)?.port(index)
  }

  /** The page gave all of a stretch, or can't. False when that one isn't wanted any more. @param isMakeshift Something stands in it for what this computer couldn't draw. */
  async drawn(id: string, index: number, isDrawn: boolean, isMakeshift = false): Promise<boolean> {
    const drawn = this.#drawnFor(id)
    return isDrawn ? await drawn?.done(index, isMakeshift) ?? false : drawn?.failed(index) ?? false
  }

  /** Another page came, which knows of nothing that the one before had begun. */
  pageCame(): void {
    this.#running?.making?.drawn?.askAgain()
  }

  /** The computer goes to sleep, and nothing goes on. */
  sleeps(): void {
    this.#running?.making?.sleeps()
  }

  /** What the page or its video chip had under way may be lost. */
  wakes(): void {
    this.#running?.making?.wakes()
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
    void this.#make(work).catch((error: unknown): Partial<VideoExport> => {
      // Whatever goes wrong at the end of one export, the next one begins.
      this.#deps.failed(error)
      return { status: "Failed", failure: null }
    }).then(outcome => {
      this.#running = undefined
      this.#end(work, outcome)
      this.#next()
    })
  }

  /** Makes one export to its end, whatever that is. Afterwards its finished file is left of it, and the parts that are kept. */
  async #make(work: ExportWork): Promise<Partial<VideoExport>> {
    const { order, path, cleaned, stop: { signal } } = work
    const { files, pace, makeWay, failed } = this.#deps
    const { fileName } = this.#list.video(order.id)
    const change = (changes: Partial<VideoExport>) => void this.#list.change(order.id, changes)
    change({ status: "Running" })
    try {
      await makeWay()
      await pace.open()
      const making = new ExportMaking(this.#deps, {
        order, path, fileName, cleaned, change, needs: this.#needs, need: await this.#needs.of(order),
        progress: (percentDone, secondsLeft) => this.#list.progress(order.id, percentDone, secondsLeft),
        exportIds: () => this.#list.videos.map(({ id }) => id),
      })
      work.making = making
      const madeFrames = await making.make(signal)
      const { name, sizeBytes } = await this.#keep(work, fileName)
      const tookSeconds = making.seconds
      await making.learn().catch(failed)
      return { status: "Completed", fileName: name, percentDone: 100, tookSeconds: Math.round(tookSeconds), sizeBytes, madeSeconds: madeFrames / order.frameRate }
    } catch (error) {
      if (signal.aborted) return { status: "Cancelled" }
      failed(error)
      if (error instanceof CameOutWrong) return { status: "Failed", failure: null, cameOutWrong: true }
      await this.#clean(order.id, path, fileName)
      // The film turned out larger than films usually are, so the founder hears what is enough in any case.
      if (error instanceof FullDisk) return { status: "Failed", failure: "DiskFull", missingBytes: Math.max(LEAST_MISSING_BYTES, await this.#needs.mostMissing(order, path)) }
      return { status: "Failed", failure: await files.canSave(path) ? null : "FolderRefused" }
    } finally {
      work.making?.end()
      await this.#clean(order.id, path, fileName)
    }
  }

  /** Gives the finished files their names. A file that is to be replaced and is open in a player stays, and the new one goes beside it. */
  async #keep({ order, path }: ExportWork, fileName: string): Promise<{ readonly name: string, readonly sizeBytes: number }> {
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
  async #missingFile({ files = [], sound }: Pick<ExportOrder, "files" | "sound">): Promise<Problem | undefined> {
    const { recordings } = this.#deps
    for (const id of new Set([...files, ...sound.map(({ recording }) => recording)])) {
      if (await recordings.open(id)) continue
      const known = await recordings.find(id)
      return { code: "NotHere", ...known && { fileName: known.name } }
    }
    return undefined
  }

  /** What can't be removed only takes room, and the next start tries again. */
  async #clean(id: string, path: string, fileName: string): Promise<void> {
    const { store, files, failed } = this.#deps
    await Promise.all([store.removeFolder(id).catch(failed), files.removeParts(path, fileName).catch(failed)])
  }

  #end(work: ExportWork, outcome: Partial<VideoExport>): void {
    this.#work.delete(work.order.id)
    this.#list.change(work.order.id, { secondsLeft: null, ...outcome })
    work.letGo()
    work.ended.resolve(undefined)
  }

  /** What the page draws for an export, while that one is made. */
  #drawnFor(id: string): DrawnStretches | undefined {
    return this.#running?.order.id === id ? this.#running.making?.drawn : undefined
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
