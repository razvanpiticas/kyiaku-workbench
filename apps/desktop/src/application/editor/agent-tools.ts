import {
  ONLY_THE_FOUNDER_ADDS, type Answer, type ExportVideoInput, type Failure, type FileUse, type LinkEvent, type ListVideoFilesInput, type LookInput, type PhotographInput, type Problem, type Result,
  type TranscribeInput, type Transcription, type VideoExport,
} from "@workbench/contracts"

import type { AgentLooks, LookedAt, SeenMoment } from "./agent-looks.ts"
import type { AgentWork } from "./agent-work.ts"
import type { RecordingFile } from "./file-kinds.ts"
import type { LocalFiles, UsedFile } from "./local-files.ts"
import { ANY_PAGE, type PageOpen, type WantedPage } from "./page-open.ts"
import type { PagePhoto, PagePhotos } from "./page-photos.ts"
import type { Transcriptions } from "./transcriptions.ts"

interface ProjectRecording {
  readonly id: string
  readonly fileName: string
  readonly fingerprint: string
  /** It is the intro or the outro of a look: the page brings its file to this computer, and nobody writes its words down. */
  readonly isOfLook: boolean
}

/** A project as its product answers it for the member. */
export interface MemberProject {
  readonly name: string
  readonly recordings: readonly ProjectRecording[]
  /** The recordings that are in its film, with the sound whose words are written down. */
  readonly used: readonly { readonly id: string, readonly spokenTrack: number, readonly language: string, readonly hasSound: boolean }[]
  /** Whether nothing is left in the video. */
  readonly isEmpty: boolean
}

/** The member's own projects, asked for with the member's own sign-in. */
export interface MemberProjects {
  /**
   * Whether the organisation has an active plan or trial. Nothing comes back while the member isn't signed in. It rejects when
   * nobody answers: an unanswered question is no yes.
   */
  mayWrite(signal: AbortSignal): Promise<boolean | undefined>
  /** Nothing comes back for a project that the member doesn't have. */
  read(projectId: string, signal: AbortSignal): Promise<MemberProject | undefined>
}

/** The tab of one session, and what it can do with the page beside it. */
export interface ProjectPage {
  readonly tab: string
  /** Whether the member sees that tab. Only then its agent may bring them to another page. */
  isInFront(): boolean
  /** Opens a page in front of the member. */
  open(page: WantedPage, signal: AbortSignal): Promise<Result<unknown>>
}

/** Said while an agent needs a project that nobody has open. */
export interface ProjectClosed {
  readonly status: "ProjectClosed"
  readonly next: string
}

interface VideoAgentDependencies {
  readonly projects: MemberProjects
  readonly files: Pick<LocalFiles, "here" | "openRecording" | "usedFor">
  readonly transcriptions: Pick<Transcriptions, "write" | "soFar">
  readonly exports: { list(): readonly VideoExport[] }
  readonly looks: Pick<AgentLooks, "look">
  readonly photos: PagePhotos
  readonly pages: PageOpen
  readonly work: Pick<AgentWork, "mayOpen" | "waitsForPage" | "videoRefusalFor">
  /** Keeps the open page drawing while nobody sees it, until the returned function runs. */
  readonly keepAwake: () => () => void
  /** Where the plans are. */
  readonly plans: string
  readonly tell: (event: Extract<LinkEvent, { kind: "agentExport" }>) => void
  readonly newId: () => string
  readonly failed: (error: unknown) => void
}

/** How far the words of a recording are written down. */
export type WordsReport = Pick<Transcription, "writtenMs" | "lengthMs" | "isWriting">
/** An export as an agent hears of it. */
export type ExportReport = Pick<VideoExport, "status" | "fileName" | "folder" | "percentDone" | "secondsLeft" | "tookSeconds" | "failure" | "missingBytes"> & {
  readonly exportId: string
  /** How much of the video was drawn for it. Null until the file is there, as the time it took. */
  readonly secondsMadeAgain: number | null
}

/** A file that the founder used, as an agent may name it to Benevox. It holds no path. */
export interface NamedVideoFile {
  /** Its fingerprint. */
  readonly file: string
  readonly name: string
  readonly kind: "Picture" | "Clip" | "Music" | "ShortSound"
  /** Null for a picture. */
  readonly lengthMs: number | null
}

/** What an agent may lay over a video or play under it. A camera's file belongs to its recording. */
const NAMED_USES: readonly FileUse[] = ["PictureOrClip", "Music", "ShortSound"]
const MOST_NAMED = 200

type AgentExport = Extract<LinkEvent, { kind: "agentExport" }>
type SpokenSound = MemberProject["used"][number]
interface Ready {
  readonly project: MemberProject
  /** This computer's id of the file behind each recording. */
  readonly fileOf: ReadonlyMap<string, string>
}

/** The page has to open the project and bring its words before it can order an export. */
const START_MS = 45_000
/** An agent asks again after this long, so a call never hangs for a whole export. */
const FOLLOW_MS = 25_000
/** Claude Code moves a call that takes two minutes to the background, and its agent would go on without the answer. */
const WAITS_MS = 90_000

/** The same for what any page of Benevox can draw. */
const NO_PAGE: ProjectClosed = { status: "ProjectClosed", next: "Call this again. It goes on by itself once a page of Benevox is open." }
const CLOSED: ProjectClosed = { status: "ProjectClosed", next: "Call this again, and don't end your work for it: it goes on by itself when the founder opens the project. Never open it yourself: they left it, and read in their list of projects that you wait." }

/**
 * What an agent does with the videos of this computer. It names projects and recordings by their ids and nothing else, so it
 * reaches no file that the founder didn't add. The plan is asked for before everything; the page and the product's own
 * services ask once more, so nothing is won by taking this check out.
 */
export class VideoAgentTools {
  readonly #deps: VideoAgentDependencies
  /** The exports that a page was asked for and hasn't ordered yet. */
  readonly #asked = new Map<string, { readonly event: AgentExport, readonly answered: (answer: Answer<VideoExport>) => void }>()
  readonly #following = new Set<() => void>()
  readonly #listening = new Set<() => void>()
  /** Settles when the page is done with everything that was asked of it so far. */
  #page: Promise<void> = Promise.resolve()

  constructor(deps: VideoAgentDependencies) {
    this.#deps = deps
  }

  /** Writes a recording's words down, or goes on, and waits a while for the end. The open page keeps them. */
  async transcribe({ projectId, recordingId }: TranscribeInput, page: ProjectPage, signal: AbortSignal): Promise<Result<WordsReport | ProjectClosed>> {
    const ready = await this.#readyFor(page, projectId, signal)
    if (!ready.ok) return ready
    const { project, fileOf } = ready.value
    const used = project.used.find(({ id }) => id === recordingId)
    if (!used) return refusal("invalid", project.recordings.some(({ id }) => id === recordingId) ? "This recording was taken out of the video, so nobody needs its words." : ONLY_THE_FOUNDER_ADDS)
    if (project.recordings.some(({ id, isOfLook }) => id === recordingId && isOfLook)) return refusal("invalid", "This is the intro or outro of the look. Nobody needs its words.")
    if (!used.hasSound) return refusal("invalid", "This recording has no sound, so there are no words to write down.")
    const { files, transcriptions, pages } = this.#deps
    const file = await files.openRecording(fileOf.get(recordingId) ?? "")
    if (!file) return refusal("invalid", ONLY_THE_FOUNDER_ADDS)
    const untilMs = Date.now() + WAITS_MS
    for (;;) {
      const begun = await this.#inPage({ projectId }, page, signal, untilMs, async () => ({ ok: true, value: await transcriptions.write(file, used.spokenTrack, used.language) }))
      if (!begun.ok || "status" in begun.value) return begun
      await this.#listened(projectId, file, used, untilMs, signal)
      if (signal.aborted) return CANCELLED
      // The open page is what keeps the words. So without it an agent waits, and never hears that they are there.
      if (pages.isOpen({ projectId })) return { ok: true, value: await this.#wordsOf(file, used) }
    }
  }

  async #wordsOf(file: RecordingFile, { spokenTrack, language }: SpokenSound): Promise<WordsReport> {
    const { writtenMs, lengthMs, isWriting } = await this.#deps.transcriptions.soFar(file, spokenTrack, language)
    return { writtenMs, lengthMs, isWriting }
  }

  /** Waits until everything is written down, nothing more comes, the project is closed, or time is up. */
  async #listened(projectId: string, file: RecordingFile, used: SpokenSound, untilMs: number, signal: AbortSignal): Promise<void> {
    const { pages, failed } = this.#deps
    const { promise: ended, resolve } = Promise.withResolvers<undefined>()
    const done = () => resolve(undefined)
    const look = () => {
      void this.#wordsOf(file, used).then(({ writtenMs, lengthMs, isWriting }) => {
        if (!isWriting || writtenMs === lengthMs || !pages.isOpen({ projectId })) done()
      }, (error: unknown) => {
        failed(error)
        done()
      })
    }
    const late = setTimeout(done, untilMs - Date.now())
    const unwatch = pages.watch(look)
    this.#listening.add(look)
    signal.addEventListener("abort", done, { once: true })
    try {
      look()
      await ended
    } finally {
      clearTimeout(late)
      unwatch()
      this.#listening.delete(look)
      signal.removeEventListener("abort", done)
    }
  }

  /** Has the open page order the export, into the folder that was used last. */
  async export({ projectId, fileName, size }: ExportVideoInput, page: ProjectPage, signal: AbortSignal): Promise<Result<ExportReport | ProjectClosed>> {
    const ready = await this.#readyFor(page, projectId, signal, true)
    if (!ready.ok) return ready
    if (ready.value.project.isEmpty) return refusal("invalid", "Nothing is left to export in this project. Bring something back first.")
    const { project } = ready.value
    return this.#inPage({ projectId }, page, signal, Date.now() + WAITS_MS, async () => await this.#lateFile(project) ?? this.#order({ kind: "agentExport", projectId, fileName: fileName ?? null, size: size ?? null, request: this.#deps.newId() }, signal))
  }

  /** What keeps an export back while an intro or an outro isn't here. The open page brings it. */
  async #lateFile({ recordings, used }: MemberProject): Promise<Result<never> | undefined> {
    const ofLook = recordings.filter(({ id, isOfLook }) => isOfLook && used.some(recording => recording.id === id))
    const here = await this.#deps.files.here(ofLook.map(({ fingerprint }) => fingerprint))
    const late = ofLook.find(({ fingerprint }) => here[fingerprint]?.isMissing ?? true)
    return late && refusal("invalid", `“${late.fileName}” is still on its way to this computer. Ask again in a minute.`)
  }

  /** Asks the open page for an export, and waits until it ordered one. */
  async #order(event: AgentExport, signal: AbortSignal): Promise<Result<ExportReport>> {
    const { request } = event
    const { promise: ordered, resolve } = Promise.withResolvers<Answer<VideoExport> | undefined>()
    this.#asked.set(request, { event, answered: resolve })
    const late = setTimeout(() => resolve(undefined), START_MS)
    const gaveUp = () => resolve(undefined)
    signal.addEventListener("abort", gaveUp, { once: true })
    try {
      this.#deps.tell(event)
      const answer = await ordered
      if (!answer) return refusal("timeout", "The project didn't start its export in time. Look at Export in the project with the founder: it says what is missing.")
      return answer.ok ? { ok: true, value: reportOf(answer.value) } : refusal("invalid", REFUSED[answer.problem.code] ?? "This computer couldn't start the export. Try again.")
    } finally {
      clearTimeout(late)
      signal.removeEventListener("abort", gaveUp)
      this.#asked.delete(request)
    }
  }

  /** Waits a while for the end of an export, and says how far it is. */
  async follow(exportId: string, signal: AbortSignal): Promise<Result<ExportReport>> {
    const allowed = await this.#allowed(signal)
    if (!allowed.ok) return allowed
    const find = () => this.#deps.exports.list().find(({ id }) => id === exportId)
    if (!find()) return refusal("invalid", "There is no export with this id. export_video answers it.")
    const { promise: ended, resolve } = Promise.withResolvers<undefined>()
    const look = () => { if (!isUnderWay(find())) resolve(undefined) }
    const late = setTimeout(() => resolve(undefined), FOLLOW_MS)
    const gaveUp = () => resolve(undefined)
    this.#following.add(look)
    signal.addEventListener("abort", gaveUp, { once: true })
    try {
      look()
      await ended
    } finally {
      clearTimeout(late)
      signal.removeEventListener("abort", gaveUp)
      this.#following.delete(look)
    }
    const video = find()
    return video ? { ok: true, value: reportOf(video) } : refusal("invalid", "This export isn't in the list any more.")
  }

  /** The finished picture at some moments, drawn by the page as it draws an export; or a look, or a piece of one, which any page of the product draws. */
  async lookAt({ projectId, lookId, pieceId, momentsMs, isLarge }: LookInput, page: ProjectPage, signal: AbortSignal): Promise<Result<readonly SeenMoment[] | ProjectClosed>> {
    if (lookId !== undefined) return this.#lookAtLook({ lookId, pieceId: pieceId ?? null, isLarge: isLarge ?? false }, momentsMs, page, signal)
    if (projectId === undefined) return refusal("invalid", "Name a project or a look, one of the two.")
    const ready = await this.#readyFor(page, projectId, signal)
    if (!ready.ok) return ready
    if (ready.value.project.isEmpty) return refusal("invalid", "Nothing is left to look at in this project. Bring something back first.")
    return this.#inPage({ projectId }, page, signal, Date.now() + WAITS_MS, () => this.#deps.looks.look({ projectId }, momentsMs, signal))
  }

  async #lookAtLook(at: Extract<LookedAt, { lookId: string }>, momentsMs: readonly number[], page: ProjectPage, signal: AbortSignal): Promise<Result<readonly SeenMoment[] | ProjectClosed>> {
    const allowed = await this.#allowed(signal)
    if (!allowed.ok) return allowed
    const reason = this.#deps.work.videoRefusalFor(page.tab, false)
    if (reason !== undefined) return refusal("denied", reason)
    return this.#inPage(ANY_PAGE, page, signal, Date.now() + WAITS_MS, () => this.#deps.looks.look(at, momentsMs, signal))
  }

  /** A public page as people see it, for an agent whose own shell can't start a browser: a brand is made from it. */
  async photograph({ url, isDark, fromPx }: PhotographInput, { tab }: ProjectPage, signal: AbortSignal): Promise<Result<PagePhoto>> {
    const allowed = await this.#allowed(signal)
    if (!allowed.ok) return allowed
    const reason = this.#deps.work.videoRefusalFor(tab, false)
    return reason === undefined ? this.#deps.photos.take({ url, isDark: isDark ?? false, fromPx: fromPx ?? 0 }, signal) : refusal("denied", reason)
  }

  /** The pictures, clips and sounds that the founder used in any project on this computer and that are still there, the last used first. */
  async listFiles({ projectId }: ListVideoFilesInput, signal: AbortSignal): Promise<Result<{ readonly files: readonly NamedVideoFile[] }>> {
    const known = await this.#project(projectId, signal)
    if (!known.ok) return known
    return { ok: true, value: { files: (await this.#deps.files.usedFor(NAMED_USES, MOST_NAMED)).map(named) } }
  }

  /** Something changed in the list of exports. */
  exportsChanged(): void {
    for (const look of [...this.#following]) look()
  }

  /** More words of a recording were written down, or nothing is written down any more. */
  wordsChanged(): void {
    for (const look of [...this.#listening]) look()
  }

  /** Another page came, which doesn't know what the one before it was asked for. */
  pageCame(): void {
    for (const { event } of this.#asked.values()) this.#deps.tell(event)
  }

  /** Who is behind an export that a page orders. */
  whoAsked(exportId: string): VideoExport["whoAsked"] {
    return this.#asked.has(exportId) ? "Agent" : "Person"
  }

  /** What became of an export that a page ordered. */
  ordered(exportId: string, answer: Answer<VideoExport>): void {
    this.#asked.get(exportId)?.answered(answer)
  }

  /**
   * Has the open project's page do something, whichever tab is in front of the member. A project that isn't open is opened once
   * for the agent whose tab they see. After that nobody takes them back to it: the call waits for them, up to a moment.
   */
  async #inPage<T>(wanted: WantedPage, page: ProjectPage, signal: AbortSignal, untilMs: number, work: () => Promise<Result<T>>): Promise<Result<T | ProjectClosed>> {
    const { pages, work: agents } = this.#deps
    for (;;) {
      const done = await this.#inTurn(async () => {
        if (signal.aborted) return CANCELLED
        if (!pages.isOpen(wanted)) {
          if (!page.isInFront() || !agents.mayOpen(page.tab, wanted)) return undefined
          const opened = await page.open(wanted, signal)
          if (!opened.ok) return opened
        }
        const rest = this.#deps.keepAwake()
        try {
          return await work()
        } finally {
          rest()
        }
      })
      if (done) return done
      const leftMs = agents.waitsForPage(page.tab, wanted)
      const isOpen = leftMs > 0 && await this.#opened(wanted, Math.min(untilMs - Date.now(), leftMs), signal)
      if (signal.aborted) return CANCELLED
      if (isOpen) continue
      return leftMs > 0 && agents.waitsForPage(page.tab, wanted) > 0 ? { ok: true, value: "projectId" in wanted ? CLOSED : NO_PAGE } : "projectId" in wanted ? CLOSED_TOO_LONG : NO_PAGE_TOO_LONG
    }
  }

  async #opened(wanted: WantedPage, withinMs: number, signal: AbortSignal): Promise<boolean> {
    const late = new AbortController()
    const timer = setTimeout(() => late.abort(), Math.max(0, withinMs))
    try {
      return await this.#deps.pages.opened(wanted, AbortSignal.any([signal, late.signal]))
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * The page shows one project at a time, so an agent that asks for two things at once gets the second when the first is done;
   * otherwise the first one's project would be left under it.
   */
  async #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const before = this.#page
    const { promise, resolve } = Promise.withResolvers<undefined>()
    this.#page = promise.then(() => before)
    try {
      await before
      return await work()
    } finally {
      resolve(undefined)
    }
  }

  /** The project, once the plan allows it. */
  async #project(projectId: string, signal: AbortSignal): Promise<Result<MemberProject>> {
    const allowed = await this.#allowed(signal)
    if (!allowed.ok) return allowed
    const project = await this.#asking(() => this.#deps.projects.read(projectId, signal), signal)
    if (!project.ok) return project
    return project.value ? { ok: true, value: project.value } : refusal("invalid", "There is no such project. Benevox's list_edit_projects answers those there are.")
  }

  /** The same for an agent whose work the founder hasn't stopped, and that makes no file where none is wanted. */
  async #readyFor({ tab }: ProjectPage, projectId: string, signal: AbortSignal, makesFile = false): Promise<Result<Ready>> {
    const reason = this.#deps.work.videoRefusalFor(tab, makesFile)
    return reason === undefined ? this.#ready(projectId, signal) : refusal("denied", reason)
  }

  /** The project, once every recording that the founder added to its film lies on this computer too. */
  async #ready(projectId: string, signal: AbortSignal): Promise<Result<Ready>> {
    const project = await this.#project(projectId, signal)
    if (!project.ok) return project
    const { recordings, used } = project.value
    const inFilm = recordings.filter(({ id, isOfLook }) => !isOfLook && used.some(recording => recording.id === id))
    if (inFilm.length === 0) return refusal("invalid", ONLY_THE_FOUNDER_ADDS)
    const here = await this.#deps.files.here(inFilm.map(({ fingerprint }) => fingerprint))
    for (const { fingerprint, fileName } of inFilm) {
      const file = here[fingerprint]
      if (!file) return refusal("invalid", ONLY_THE_FOUNDER_ADDS)
      if (file.isMissing) return refusal("invalid", `${fileName} isn't where it was on this computer. Ask the founder to open the project and press Find it.`)
    }
    return { ok: true, value: { project: project.value, fileOf: new Map(inFilm.flatMap(({ id, fingerprint }) => here[fingerprint] ? [[id, here[fingerprint].id] as const] : [])) } }
  }

  async #allowed(signal: AbortSignal): Promise<Result<undefined>> {
    const mayWrite = await this.#asking(() => this.#deps.projects.mayWrite(signal), signal)
    if (!mayWrite.ok) return mayWrite
    if (mayWrite.value === undefined) return refusal("denied", "The member has to sign in to Benevox in its tab first.", "signIn")
    return mayWrite.value ? { ok: true, value: undefined } : refusal("denied", `Editing videos needs an active plan or trial, and this organisation has none. The plans are at ${this.#deps.plans}. What was done before stays.`)
  }

  /** Nothing goes on after a question that nobody answered. */
  async #asking<T>(ask: () => Promise<T>, signal: AbortSignal): Promise<Result<T>> {
    try {
      return { ok: true, value: await ask() }
    } catch (error) {
      if (signal.aborted) return refusal("cancelled", "Cancelled")
      this.#deps.failed(error)
      return refusal("offline", "Benevox didn't say whether this may be done, so nothing was done. Try again.", "retry")
    }
  }
}

const CANCELLED = refusal("cancelled", "Cancelled")
const NO_PAGE_TOO_LONG = refusal("invalid", "No page of Benevox was open for 20 minutes, so nobody could draw it. Go on without looking, and say in your report what you could not see.")
const CLOSED_TOO_LONG = refusal("invalid", "The project was closed for 20 minutes, so this work was ended. Say so in one sentence and end your turn.")

const REFUSED: Readonly<Partial<Record<Problem["code"], string>>> = {
  NoRoom: "The disk has no room for this video. The founder can make room, or choose another folder under Export.",
  FolderRefused: "This computer lets nobody save in the folder that was used last. The founder can choose another one under Export.",
  NotHere: "A recording of this project isn't where it was. Ask the founder to open the project and press Find it.",
}

function isUnderWay(video: VideoExport | undefined): boolean {
  return video?.status === "Waiting" || video?.status === "Running"
}

function reportOf({ id, status, fileName, folder, percentDone, secondsLeft, tookSeconds, madeSeconds, failure, missingBytes }: VideoExport): ExportReport {
  // A tenth of a second says enough: a picture more or less isn't worth a word.
  const secondsMadeAgain = madeSeconds === undefined ? null : Math.round(madeSeconds * 10) / 10
  return { exportId: id, status, fileName, folder, percentDone, secondsLeft, tookSeconds, secondsMadeAgain, failure, missingBytes }
}

function named({ file, use }: UsedFile): NamedVideoFile {
  const { fingerprint, fileName } = file
  const lengthMs = file.kind === "Picture" ? null : file.lengthMs
  if (use === "Music" || use === "ShortSound") return { file: fingerprint, name: fileName, kind: use, lengthMs }
  return { file: fingerprint, name: fileName, kind: file.kind === "Picture" ? "Picture" : "Clip", lengthMs }
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"] = "review"): { readonly ok: false, readonly error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
