import { encodingOf, FILE_ENCODINGS, fitsFormat, type Answer, type ExportKind, type ExportOrder, type LinkEvent, type LinkInput, type LinkValue, type Problem, type VideoExport } from "@workbench/contracts"

import type { CopiedRecordings } from "./copied-recordings.ts"
import type { DrawnStretches } from "./drawn-stretches.ts"
import { ExportList, isActive } from "./export-list.ts"
import { CameOutWrong, ExportMaking, type ExportMakingDependencies } from "./export-making.ts"
import { ExportNeeds } from "./export-needs.ts"
import { ExportOrders } from "./export-orders.ts"
import type { ExportPace } from "./export-pace.ts"
import { keysOf } from "./export-plan.ts"
import { FileInUse } from "./export-ports.ts"
import { ExportScenes } from "./export-scenes.ts"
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
  readonly pace: ExportMakingDependencies["pace"] & Pick<ExportPace, "open" | "forEncoding">
  /** Where a folder is that the page was told of. */
  readonly folderAt: (id: string) => string | undefined
  readonly tell: (event: Extract<LinkEvent, { kind: "exports" | "stretch" | "stretches" | "exportAgain" }>) => void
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
  rests?: boolean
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
  readonly #orders: ExportOrders
  readonly #held = new Map<string, () => void>()
  readonly #continued = new Map<string, string>()
  readonly #tried = new Map<string, Promise<boolean>>()
  #trial = Promise.resolve()
  readonly #work = new Map<string, ExportWork>()
  #running: ExportWork | undefined
  #isLeaving = false

  private constructor(deps: ExportsDependencies, list: ExportList) {
    this.#deps = deps
    this.#list = list
    this.#needs = new ExportNeeds(deps)
    this.#orders = new ExportOrders(list)
  }

  /** What was unfinished when Workbench ended rests. Its temporary files go and its finished stretches stay. */
  static async open(deps: ExportsDependencies): Promise<Exports> {
    const list = await ExportList.open({ ...deps, changed: () => deps.changed(exports.isRunning) })
    const exports: Exports = new Exports(deps, list)
    for (const { video, path } of list.all.filter(({ video }) => isActive(video))) await exports.#clean(video.id, path, video.fileName, video.kind)
    await list.stopUnfinished()
    for (const { video, order, heldKeys } of list.all) {
      if (video.status === "Stopped") exports.#held.set(video.id, deps.kept.hold(heldKeys ?? (order && keysOf(order)) ?? []))
    }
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

  /** The parts that were actually removed, including those held for stopped exports. */
  partsCleared(keys: ReadonlySet<string>): void {
    this.#list.partsCleared(keys)
  }

  /** A follower of the stopped id keeps hearing about the file the page planned afresh. */
  find(id: string): VideoExport | undefined {
    const current = this.#continued.get(id) ?? id
    if (!this.#list.has(current)) return
    const video = this.#list.video(current)
    if (!video.rows) return video
    const row = this.#list.videos.findLast(one => one.rows?.group === video.rows?.group && one.status !== "Waiting")
    return row ?? video
  }

  /** One large trial at a time, and only the first time for this format, size and rate. */
  async fits(input: LinkInput<"exports.limits">): Promise<boolean> {
    if (!fitsFormat(input)) return false
    if (input.width * input.height <= 4096 * 2160) return true
    const key = [encodingOf(input), input.width, input.height, input.frameRate].join("/")
    const known = this.#tried.get(key)
    if (known) return known
    const result = this.#trial.then(() => this.#deps.engine.fits?.(input) ?? false)
    this.#tried.set(key, result)
    this.#trial = result.then(() => undefined, () => { this.#tried.delete(key) })
    return result
  }

  /** How long an export of this film would take, how large its file gets, and what room it needs. */
  async estimate({ lastExport, ...asked }: LinkInput<"exports.estimate">): Promise<Answer<LinkValue<"exports.estimate">>> {
    const { folderAt, kept } = this.#deps
    const pace = this.#deps.pace.forEncoding(encodingOf(asked), asked.width * asked.height)
    const path = folderAt(asked.folder)
    if (path === undefined) return { ok: false, problem: { code: "FolderRefused" } }
    const problem = await this.#missingFile(asked)
    if (problem) return { ok: false, problem }
    await pace.open()
    const need = await this.#needs.of(asked)
    const { neededBytes, freeBytes } = await this.#needs.roomFor(need, path)
    const isLastKept = lastExport !== null && kept.isWhole(lastExport)
    const scenes = new ExportScenes(asked, need.draw)
    const seconds = pace.secondsFor(need.work) + scenes.extraSeconds(pace.secondsOf("Pictures", asked.width * asked.height))
    return { ok: true, value: { seconds, sizeBytes: need.sizes.fileBytes, neededBytes, freeBytes, framesToDraw: need.framesToDraw, isLastKept, ...scenes.slowest && { slowestScene: scenes.slowest } } }
  }

  async start(order: ExportOrder, whoAsked: VideoExport["whoAsked"]): Promise<Answer<VideoExport>> {
    // The same order twice, as after an answer that got lost, is one export.
    if (this.#list.has(order.id)) return { ok: true, value: this.#list.video(order.id) }
    if (!this.#orders.valid(order) || !await this.fits({ ...order, kind: order.kind ?? "Mp4", isHdr: order.isHdr ?? false, isFullColour: order.isFullColour ?? false })) return { ok: false, problem: { code: "NotUsable" } }
    const { files, folderAt } = this.#deps
    const path = folderAt(order.folder)
    if (path === undefined || !await files.canSave(path)) return { ok: false, problem: { code: "FolderRefused" } }
    if (order.moreToCome) return { ok: true, value: this.#orders.waiting(order, whoAsked, files.nameOf(path), order.fileName, 0) }
    const problem = await this.#missingFile(order)
    if (problem) return { ok: false, problem }
    const need = await this.#needs.of(order)
    const { missingBytes } = await this.#needs.roomFor(need, path)
    if (missingBytes > 0) return { ok: false, problem: { code: "NoRoom", missingBytes } }
    const cleaned = FILE_ENCODINGS[encodingOf(order)].sound ? await cleanedVoicesOf(order.sound, this.#deps.recordings) : []
    const fileName = order.whenTaken === "Replace" ? order.fileName : freeName(order.fileName, [...await files.takenNames(path), ...this.underWay(path)])
    if (this.#list.has(order.id)) return { ok: true, value: this.#list.video(order.id) }
    if (!this.#orders.valid(order)) return { ok: false, problem: { code: "NotUsable" } }
    const video = this.#orders.waiting(order, whoAsked, files.nameOf(path), fileName, need.sizes.fileBytes)
    // From now on, and not only once it waits for them: the founder may turn the cleaning off while its pictures are drawn.
    const held = cleaned.map(voice => this.#deps.voices.hold(...voice))
    // Take over the reusable parts before releasing the stopped order, even while another export runs.
    if (order.goesOn) held.push(this.#deps.kept.hold(need.keys))
    this.#work.set(order.id, { order, path, cleaned, stop: new AbortController(), letGo: () => { for (const letGo of held) letGo() }, ended: Promise.withResolvers() })
    this.#list.add({ video, path, order, heldKeys: need.keys })
    if (order.goesOn) {
      for (const [id, following] of this.#continued) if (following === order.goesOn) this.#continued.set(id, order.id)
      this.#continued.set(order.goesOn, order.id)
      this.#release(order.goesOn)
    }
    this.#next()
    return { ok: true, value: this.#list.video(order.id) }
  }

  async add(part: LinkInput<"exports.add">): Promise<Answer<VideoExport>> {
    const found = this.#orders.add(part)
    if (!found) return { ok: false, problem: { code: "NotHere" } }
    if (part.moreToCome) return { ok: true, value: found.video }
    return this.start(found.order, found.video.whoAsked)
  }

  rowFailed(row: LinkInput<"exports.rowFailed">): void {
    this.#orders.rowFailed(row)
  }

  /** Rest after the stretch that is already on its way. At shutdown the page goes too, so no more pictures are expected. */
  async stop(id: string): Promise<VideoExport> {
    const work = this.#work.get(id)
    if (!work) return this.#list.video(id)
    work.rests = true
    if (!this.#isLeaving) await work.making?.drawn?.finishStarted()
    if (this.#work.get(id) === work) {
      work.stop.abort(new Error("The export was stopped for now"))
      if (this.#running !== work) this.#end(work, { status: "Stopped" })
    }
    await work.ended.promise
    await this.#list.saved
    return this.#list.video(id)
  }

  /** The page plans the film afresh. Its new order names this stopped one and takes over the hold. */
  goOn(id: string): VideoExport {
    const video = this.#list.video(id)
    if (video.status === "Stopped") this.#deps.tell({ kind: "exportAgain", id, projectId: video.projectId })
    return video
  }

  drop(id: string): VideoExport {
    const video = this.#list.video(id)
    if (video.status !== "Stopped") return video
    this.#release(id)
    return this.#list.end(id, { status: "Cancelled" })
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
    await this.#deps.files.show(path, video.fileName, video.kind)
    return video
  }

  async play(id: string): Promise<Answer<VideoExport>> {
    const { video, path } = this.#list.get(id)
    return await this.#deps.files.play(path, video.fileName, video.kind) ? { ok: true, value: video } : { ok: false, problem: { code: "NotHere", fileName: video.fileName } }
  }

  /** A project was deleted: its finished files stay where they are, and nobody asks about them any more. */
  leave(projectId: string): void {
    for (const video of this.#list.videos) if (video.projectId === projectId) this.#release(video.id)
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
    this.#orders.forget()
    await Promise.all([...this.#work.keys()].map(id => this.stop(id)))
    await this.#list.saved
    for (const id of this.#held.keys()) this.#release(id)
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
    const { files, makeWay, failed } = this.#deps
    const pace = this.#deps.pace.forEncoding(encodingOf(order), order.width * order.height)
    const { fileName } = this.#list.video(order.id)
    const change = (changes: Partial<VideoExport>) => void this.#list.change(order.id, changes)
    if (order.row) this.#orders.advanced(order.row)
    change({ status: "Running" })
    try {
      await makeWay()
      await pace.open()
      const making = new ExportMaking({ ...this.#deps, pace }, {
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
      if (signal.aborted) return { status: work.rests ? "Stopped" : "Cancelled" }
      failed(error)
      if (error instanceof CameOutWrong) return { status: "Failed", failure: null, cameOutWrong: true }
      await this.#clean(order.id, path, fileName, order.kind)
      // The film turned out larger than films usually are, so the founder hears what is enough in any case.
      if (error instanceof FullDisk) return { status: "Failed", failure: "DiskFull", missingBytes: Math.max(LEAST_MISSING_BYTES, await this.#needs.mostMissing(order, path)) }
      return { status: "Failed", failure: await files.canSave(path) ? null : "FolderRefused" }
    } finally {
      work.making?.end()
      await this.#clean(order.id, path, fileName, order.kind)
    }
  }

  /** Gives the finished files their names. A file that is to be replaced and is open in a player stays, and the new one goes beside it. */
  async #keep({ order, path }: ExportWork, fileName: string): Promise<{ readonly name: string, readonly sizeBytes: number }> {
    const { files } = this.#deps
    const partName = order.kind === "Pictures" ? order.id : fileName
    if (order.whenTaken === "Replace") {
      const sizeBytes = await files.keep(path, partName, fileName, order.kind).catch((error: unknown) => {
        if (error instanceof FileInUse) return undefined
        throw error
      })
      if (sizeBytes !== undefined) return { name: fileName, sizeBytes }
    }
    const name = freeName(fileName, await files.takenNames(path))
    return { name, sizeBytes: await files.keep(path, partName, name, order.kind) }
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
  async #clean(id: string, path: string, fileName: string, kind?: ExportKind): Promise<void> {
    const { store, files, failed } = this.#deps
    await Promise.all([store.removeFolder(id).catch(failed), files.removeParts(path, kind === "Pictures" ? id : fileName, kind).catch(failed)])
  }

  #end(work: ExportWork, outcome: Partial<VideoExport>): void {
    const { id, row } = work.order
    this.#work.delete(id)
    const keys = work.making?.keys ?? this.#list.get(id).heldKeys ?? []
    if (outcome.status === "Stopped") this.#held.set(id, this.#deps.kept.hold(keys))
    if (row && outcome.status === "Failed") this.rowFailed({ ...row, why: outcome.failure ?? "The file could not be made.", file: null })
    const closed = this.#isLeaving && outcome.status === "Stopped"
    this.#list.end(id, closed ? { ...outcome, wasClosed: true } : outcome, keys)
    work.letGo()
    work.ended.resolve(undefined)
  }

  #release(id: string): void {
    this.#held.get(id)?.()
    this.#held.delete(id)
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
