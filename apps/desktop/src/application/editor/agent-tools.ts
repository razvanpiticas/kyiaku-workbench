import { ONLY_THE_FOUNDER_ADDS, type Answer, type ExportVideoInput, type Failure, type LinkEvent, type Problem, type Result, type TranscribeInput, type Transcription, type VideoExport } from "@workbench/contracts"

import type { LocalFiles } from "./local-files.ts"
import type { Transcriptions } from "./transcriptions.ts"

/** A project as its product answers it for the member. */
export interface MemberProject {
  readonly name: string
  readonly recordings: readonly { readonly id: string, readonly fileName: string, readonly fingerprint: string }[]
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

/** The page of one session. It works only while the member sees that session's tab. */
export interface ProjectPage {
  /** Opens a project, unless it is open already. */
  open(projectId: string, signal: AbortSignal): Promise<Result<unknown>>
}

interface VideoAgentDependencies {
  readonly projects: MemberProjects
  readonly files: Pick<LocalFiles, "here" | "openRecording">
  readonly transcriptions: Pick<Transcriptions, "write">
  readonly exports: { list(): readonly VideoExport[] }
  /** Where the plans are. */
  readonly plans: string
  readonly tell: (event: Extract<LinkEvent, { kind: "agentExport" }>) => void
  readonly newId: () => string
  readonly failed: (error: unknown) => void
}

/** How far the words of a recording are written down. */
export type WordsReport = Pick<Transcription, "writtenMs" | "lengthMs" | "isWriting">
/** An export as an agent hears of it. */
export type ExportReport = Pick<VideoExport, "status" | "fileName" | "folder" | "percentDone" | "secondsLeft" | "failure" | "missingBytes"> & { readonly exportId: string }

type AgentExport = Extract<LinkEvent, { kind: "agentExport" }>
interface Ready {
  readonly project: MemberProject
  /** This computer's id of the file behind each recording. */
  readonly fileOf: ReadonlyMap<string, string>
}

/** The page has to open the project and bring its words before it can order an export. */
const START_MS = 45_000
/** An agent asks again after this long, so a call never hangs for a whole export. */
const FOLLOW_MS = 25_000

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

  constructor(deps: VideoAgentDependencies) {
    this.#deps = deps
  }

  /** Begins to write a recording's words down, or goes on, and says how far they are. The open page keeps them. */
  async transcribe({ projectId, recordingId }: TranscribeInput, page: ProjectPage, signal: AbortSignal): Promise<Result<WordsReport>> {
    const ready = await this.#ready(projectId, signal)
    if (!ready.ok) return ready
    const { project, fileOf } = ready.value
    const used = project.used.find(({ id }) => id === recordingId)
    if (!used) return refusal("invalid", project.recordings.some(({ id }) => id === recordingId) ? "This recording was taken out of the video, so nobody needs its words." : ONLY_THE_FOUNDER_ADDS)
    if (!used.hasSound) return refusal("invalid", "This recording has no sound, so there are no words to write down.")
    const opened = await page.open(projectId, signal)
    if (!opened.ok) return opened
    const file = await this.#deps.files.openRecording(fileOf.get(recordingId) ?? "")
    if (!file) return refusal("invalid", ONLY_THE_FOUNDER_ADDS)
    const { writtenMs, lengthMs, isWriting } = await this.#deps.transcriptions.write(file, used.spokenTrack, used.language)
    return { ok: true, value: { writtenMs, lengthMs, isWriting } }
  }

  /** Has the open page order the export, into the folder that was used last. */
  async export({ projectId, fileName, size }: ExportVideoInput, page: ProjectPage, signal: AbortSignal): Promise<Result<ExportReport>> {
    const ready = await this.#ready(projectId, signal)
    if (!ready.ok) return ready
    if (ready.value.project.isEmpty) return refusal("invalid", "Nothing is left to export in this project. Bring something back first.")
    const opened = await page.open(projectId, signal)
    if (!opened.ok) return opened
    const request = this.#deps.newId()
    const { promise: ordered, resolve } = Promise.withResolvers<Answer<VideoExport> | undefined>()
    const event: AgentExport = { kind: "agentExport", projectId, fileName: fileName ?? null, size: size ?? null, request }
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

  /** Something changed in the list of exports. */
  exportsChanged(): void {
    for (const look of [...this.#following]) look()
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

  /** The project, once the plan allows it and every recording in its film lies on this computer. */
  async #ready(projectId: string, signal: AbortSignal): Promise<Result<Ready>> {
    const allowed = await this.#allowed(signal)
    if (!allowed.ok) return allowed
    const project = await this.#asking(() => this.#deps.projects.read(projectId, signal), signal)
    if (!project.ok) return project
    if (!project.value) return refusal("invalid", "There is no such project. Benevox's list_edit_projects answers those there are.")
    const { recordings, used } = project.value
    if (used.length === 0) return refusal("invalid", ONLY_THE_FOUNDER_ADDS)
    const inFilm = recordings.filter(({ id }) => used.some(recording => recording.id === id))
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

const REFUSED: Readonly<Partial<Record<Problem["code"], string>>> = {
  NoRoom: "The disk has no room for this video. The founder can make room, or choose another folder under Export.",
  FolderRefused: "This computer lets nobody save in the folder that was used last. The founder can choose another one under Export.",
  NotHere: "A recording of this project isn't where it was. Ask the founder to open the project and press Find it.",
}

function isUnderWay(video: VideoExport | undefined): boolean {
  return video?.status === "Waiting" || video?.status === "Running"
}

function reportOf({ id, status, fileName, folder, percentDone, secondsLeft, failure, missingBytes }: VideoExport): ExportReport {
  return { exportId: id, status, fileName, folder, percentDone, secondsLeft, failure, missingBytes }
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"] = "review"): { readonly ok: false, readonly error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
