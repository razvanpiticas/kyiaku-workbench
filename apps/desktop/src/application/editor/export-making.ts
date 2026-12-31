import { PICTURES_DONE_PERCENT, type ExportOrder, type LinkEvent, type VideoExport } from "@workbench/contracts"

import type { DrawnStretches } from "./drawn-stretches.ts"
import { ExportFault } from "./export-fault.ts"
import type { ExportNeed, ExportNeeds } from "./export-needs.ts"
import type { ExportPace, Work } from "./export-pace.ts"
import { keysOf } from "./export-plan.ts"
import type { ExportStore, FinishedFiles } from "./export-ports.ts"
import { ExportProgress } from "./export-progress.ts"
import { ExportRun } from "./export-run.ts"
import { ExportScenes } from "./export-scenes.ts"
import { soundOf, type ExportSoundParts } from "./export-sound.ts"
import type { KeptParts } from "./kept-parts.ts"
import type { LocalFiles } from "./local-files.ts"
import { FullDisk, type VideoEngine } from "./video-engine.ts"
import type { Asked as AskedVoice, VoiceCleaning } from "./voice-cleaning.ts"

/** What every export is made with. */
export interface ExportMakingDependencies extends Pick<ExportSoundParts, "madeSounds"> {
  readonly store: ExportStore
  readonly files: FinishedFiles
  readonly recordings: Pick<LocalFiles, "open">
  readonly engine: Pick<VideoEngine, "takeEncoded" | "takePictures" | "soundPart" | "film" | "check" | "lufs" | "fits">
  readonly kept: Pick<KeptParts, "find" | "unfinished" | "keep" | "forget" | "hold" | "use" | "madeOf" | "giveWay" | "copying" | "rememberCopying">
  readonly voices: Pick<VoiceCleaning, "isDone" | "nameOf" | "whenDone">
  readonly pace: Pick<ExportPace, "secondsFor" | "secondsOf" | "secondsToDraw" | "paceOf" | "learn">
  readonly tell: (event: Extract<LinkEvent, { kind: "stretch" | "stretches" }>) => void
  readonly failed: (error: unknown) => void
}

/** One export. */
interface MadeExport {
  readonly order: ExportOrder
  /** The founder's folder, and what the file is called there. */
  readonly path: string
  readonly fileName: string
  /** The voices that it needs clean. */
  readonly cleaned: readonly AskedVoice[]
  readonly need: ExportNeed
  readonly needs: ExportNeeds
  /** Tells the page of it. */
  readonly change: (changes: Partial<VideoExport>) => void
  readonly progress: (percentDone: number, secondsLeft: number | null) => void
  /** Every export that somebody may still ask about. */
  readonly exportIds: () => readonly string[]
}

/** The file isn't what it was made of, and it wasn't the second time either. */
export class CameOutWrong extends ExportFault {}

/** How much of 100 each kind of work is of an export whose stretches have no keys: its page says from the pictures' end on that it waits for a voice. */
const SHARES_WITHOUT_KEYS: Work = { Pictures: PICTURES_DONE_PERCENT, Sound: (100 - PICTURES_DONE_PERCENT) / 2, Writing: (100 - PICTURES_DONE_PERCENT) / 2 }

/** Makes the file of one export, under another name, and compares it with what it was made of. One that isn't right is made once more. */
export class ExportMaking {
  readonly #deps: ExportMakingDependencies
  readonly #export: MadeExport
  readonly #progress: ExportProgress
  readonly #scenes: ExportScenes
  #atScene: VideoExport["atScene"]
  /** The making that is at work. */
  #run: ExportRun | undefined

  constructor(deps: ExportMakingDependencies, made: MadeExport) {
    this.#deps = deps
    this.#export = made
    this.#scenes = new ExportScenes(made.order, made.need.draw)
    this.#progress = new ExportProgress({
      pace: deps.pace, expected: made.need.work, ...!keysOf(made.order) && { shares: SHARES_WITHOUT_KEYS }, tell: made.progress,
      ...made.order.scenes?.length && {
        sceneSeconds: paces => this.#scenes.extraSeconds(deps.pace.secondsOf("Pictures", made.order.width * made.order.height, paces)),
      },
    })
  }

  /** What the page draws for it. */
  get drawn(): DrawnStretches | undefined {
    return this.#run?.drawn
  }

  /** Includes sound parts that were made for a stopped export as well as its pictures. */
  get keys(): readonly string[] {
    return this.#run?.keys ?? this.#export.need.keys
  }

  /** How long it has taken, without what it waited for. */
  get seconds(): number {
    return this.#progress.seconds
  }

  sleeps(): void {
    this.#progress.sleeps()
  }

  /** What the page or its video chip had under way may be lost. */
  wakes(): void {
    this.#progress.wakes()
    this.drawn?.askAgain()
  }

  /** The file is there: the next export is reckoned by how fast this one went. */
  async learn(): Promise<void> {
    await this.#deps.pace.learn(this.#progress.paces)
  }

  /** Nothing is told of it any more. */
  end(): void {
    this.#progress.end()
  }

  /** Resolves once the file is whole and right. The second making takes nothing out of a recording as it is. Answers how many pictures were drawn for it. */
  async make(signal: AbortSignal): Promise<number> {
    const { order, order: { id, projectId }, path, need, exportIds } = this.#export
    const { store, files, kept } = this.#deps
    const keys = keysOf(order)
    const letGo = kept.hold(keys ?? [])
    try {
      await this.#makeRoom(need)
      await files.makeFolder(path)
      const folder = await store.folder(id)
      if (keys) kept.use(projectId, keys)
      const first = this.#begin(folder, need)
      await first.make(signal)
      const isRight = await first.isRight(signal)
      const last = isRight ? first : await this.#makeAgain(folder, signal)
      if (keys) kept.madeOf(id, projectId, last.keys, exportIds())
      return first.madeFrames + (isRight ? 0 : last.madeFrames)
    } finally {
      letGo()
      this.#run?.letGo()
    }
  }

  async #makeAgain(folder: string, signal: AbortSignal): Promise<ExportRun> {
    const { order, order: { id }, path, fileName, needs, change } = this.#export
    const { files, failed } = this.#deps
    failed(new ExportFault(`The file of the export ${id} came out wrong, so it is made once more`))
    change({ isMadeAgain: true })
    this.#run?.letGo()
    // Its room is the new one's.
    await files.removeParts(path, order.kind === "Pictures" ? order.id : fileName, order.kind).catch(failed)
    const need = await needs.of(order, false)
    await this.#makeRoom(need)
    const run = this.#begin(folder, need)
    await run.make(signal)
    if (!await run.isRight(signal)) throw new CameOutWrong(`The file of the export ${id} came out wrong twice`)
    return run
  }

  async #makeRoom(need: ExportNeed): Promise<void> {
    const { missingBytes, bytesToFree } = await this.#export.needs.roomFor(need, this.#export.path)
    if (missingBytes > 0) throw new FullDisk("Another export or the founder took the room meanwhile")
    await this.#deps.kept.giveWay(bytesToFree, need.keys)
  }

  /** @param folder For what isn't kept. */
  #begin(folder: string, { sources }: ExportNeed): ExportRun {
    const { order, order: { id }, path, fileName } = this.#export
    const { store, files, engine, kept, tell, failed } = this.#deps
    const { video, ...subtitles } = files.parts(path, order.kind === "Pictures" ? order.id : fileName, order.kind)
    const run = new ExportRun({
      order, sources, engine, kept, failed,
      files: { stretch: index => store.stretchFile(folder, index), sound: index => store.soundFile(folder, index), move: (from, to) => store.move(from, to) },
      target: { video, subtitles: order.lines.length === 0 ? null : subtitles },
      sound: stopped => soundOf(order.sound, this.#deps, stopped),
      began: index => this.#at(index),
      drew: index => this.#scenes.drew(index),
      ask: (indexes, needsPictures) => {
        this.#at(indexes[0])
        if (needsPictures) this.#progress.drawsWithoutChip()
        if (keysOf(order)) tell({ kind: "stretches", exportId: id, indexes: [...indexes], needsPictures })
        else if (indexes[0] !== undefined) tell({ kind: "stretch", exportId: id, index: indexes[0], needsPictures })
      },
      progress: this.#progress,
      waitFor: sound => this.#waitForVoice(sound),
    })
    this.#run = run
    return run
  }

  #at(index?: number): void {
    if (!this.#export.order.scenes?.length) return
    const atScene = index === undefined ? null : this.#scenes.at(index)
    if (atScene?.number === this.#atScene?.number) return
    this.#atScene = atScene
    this.#export.change({ atScene, ...atScene && { reached: atScene } })
  }

  /** Every picture is made. Only when a voice of the film isn't clean yet, that is what the export waits for. */
  async #waitForVoice(sound: Promise<unknown>): Promise<void> {
    const { cleaned, change } = this.#export
    if ((await Promise.all(cleaned.map(voice => this.#deps.voices.isDone(...voice)))).every(isDone => isDone)) {
      await sound
      return
    }
    change({ waitsFor: "Voice" })
    try {
      await this.#progress.waitFor(sound)
    } finally {
      change({ waitsFor: null })
    }
  }
}
