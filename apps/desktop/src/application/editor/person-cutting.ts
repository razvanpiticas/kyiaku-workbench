import type { Answer, CutOutInput, LinkEvent, LinkInput, PersonProgress, PersonToolsState } from "@workbench/contracts"

import { identified, type ProjectAssets } from "./agent-files.ts"
import type { ReadSceneFile } from "./file-kinds.ts"
import { answered, type LocalFiles } from "./local-files.ts"
import type { ModelFiles, PersonTools } from "./person-tools.ts"
import { FolderRefusal } from "./scene-files.ts"
import type { SceneFolder } from "./scene-folder.ts"

type News = Pick<PersonProgress, "share" | "secondsLeft">
type Progress = Extract<LinkEvent, { kind: "person" }>
type Source = Extract<ReadSceneFile, { kind: "Recording" | "Picture" }>
export type CutReport = Omit<PersonProgress, "file"> & { readonly file?: string }

export interface PersonPlace {
  source(path: string): Promise<string>
  write<T>(name: string, make: (file: string) => Promise<T>): Promise<T>
}

interface PersonJob {
  readonly path: string
  readonly file: string
  readonly models: string
  readonly photograph: string | null
  readonly frameRate: number
  readonly lengthMs: number
  readonly isHdr: boolean
  readonly useCpu: boolean
}

interface PersonDependencies {
  readonly tools: Pick<PersonTools, "state" | "install" | "stop" | "files"> | undefined
  readonly files: Pick<LocalFiles, "open" | "here" | "inspect">
  readonly folder: Pick<SceneFolder, "put" | "own">
  readonly place: PersonPlace
  readonly engine: { person(job: PersonJob, news: (news: News) => void, signal: AbortSignal): Promise<void> }
  readonly newId: () => string
  readonly tell: (event: Progress) => void
  readonly failed: (error: unknown) => void
}

interface Job {
  readonly source: Source
  readonly to: string | undefined
  readonly runId: string | undefined
  readonly stop: AbortController
  readonly measured: PromiseWithResolvers<undefined>
  progress: PersonProgress
  approved: boolean
}

const UNAVAILABLE = "This copy of Workbench has no person tools."
const SOURCE_REQUIRED = "Give a clip or photograph on this computer. Use a JPEG, PNG or WebP for a photograph."
const MOST_FINISHED = 100
const MEASURE_MS = 25_000

function valid(source: ReadSceneFile | undefined): source is Source {
  return source?.kind === "Recording" || source?.kind === "Picture" && /\.(?:png|jpe?g|webp)$/i.test(source.name)
}

function ready(tools: PersonToolsState, photo: boolean): boolean {
  return tools.clips === "Ready" && (!photo || tools.photographs === "Ready")
}

function pending(job: Job): boolean {
  return ["NeedsDownload", "Waiting", "Running"].includes(job.progress.status)
}

/** The page and the agent can follow the same work. Only a press by the founder can start a download. */
export class PersonCutting {
  readonly #deps: PersonDependencies
  readonly #jobs = new Map<string, Job>()
  #turn: Promise<void> = Promise.resolve()

  constructor(deps: PersonDependencies) {
    this.#deps = deps
  }

  get inUse(): boolean {
    return [...this.#jobs.values()].some(job => job.progress.status === "Running" || job.progress.status === "Waiting")
  }

  standing(): Answer<PersonToolsState> {
    const { tools } = this.#deps
    return tools ? { ok: true, value: tools.state } : { ok: false, problem: { code: "Unsupported" } }
  }

  install(photographs: boolean): Answer<PersonToolsState> {
    const { tools } = this.#deps
    if (!tools) return { ok: false, problem: { code: "Unsupported" } }
    for (const job of this.#jobs.values()) {
      if (job.progress.status === "NeedsDownload" && (photographs || !job.progress.photograph)) job.approved = true
    }
    const state = tools.install(photographs)
    this.toolsChanged(state)
    return { ok: true, value: state }
  }

  toolsChanged(state: PersonToolsState): void {
    for (const job of this.#jobs.values()) {
      if (job.progress.status !== "NeedsDownload" || !job.approved) continue
      if (ready(state, job.progress.photograph)) this.#queue(job)
      else if (state.clips === "Failed" || job.progress.photograph && state.photographs === "Failed") {
        job.approved = false
        this.#show(job, { ...job.progress, why: "The download stopped. The founder can try again." })
      }
    }
  }

  /** A page may have come back while an agent waits for the founder, or a job is still running. */
  pageCame(): void {
    for (const job of this.#jobs.values()) if (pending(job)) this.#deps.tell({ kind: "person", ...job.progress })
  }

  async begin({ id, fileId, projectId, to }: LinkInput<"person.cutOut">): Promise<Answer<PersonProgress>> {
    if (!this.#deps.tools) return { ok: false, problem: { code: "Unsupported" } }
    const source = await this.#deps.files.open(fileId)
    if (!valid(source)) return { ok: false, problem: { code: "NotUsable" } }
    const known = this.#jobs.get(id)
    if (known && (known.runId || known.progress.projectId !== projectId || known.source.facts.fingerprint !== source.facts.fingerprint || known.to !== to)) {
      return { ok: false, problem: { code: "NotHere" } }
    }
    return { ok: true, value: (known ?? this.#start(id, projectId, source, to)).progress }
  }

  async agent(input: CutOutInput, project: ProjectAssets, runId: string, signal: AbortSignal): Promise<CutReport> {
    if (!this.#deps.tools) throw new FolderRefusal(UNAVAILABLE)
    const source = await this.#source(input, project)
    signal.throwIfAborted()
    const { projectId, to } = input
    const known = [...this.#jobs.values()].find(job => job.runId === runId && job.progress.projectId === projectId && job.to === to
      && job.source.facts.fingerprint === source.facts.fingerprint)
    const job = known ?? this.#start(this.#deps.newId(), projectId, source, to, runId)
    if (!known && job.progress.status === "Waiting") await firstEstimate(job, signal)
    if (known && job.progress.status === "NeedsDownload" && !job.approved) this.#deps.tell({ kind: "person", ...job.progress })
    const { file, ...report } = job.progress
    return { ...report, ...file && { file: file.fingerprint } }
  }

  async stop(id: string): Promise<Answer<PersonProgress>> {
    const job = this.#jobs.get(id)
    if (!job) return { ok: false, problem: { code: "NotHere" } }
    if (!pending(job)) return { ok: true, value: job.progress }
    const installing = job.approved && job.progress.status === "NeedsDownload"
    this.#end(job)
    if (installing) {
      for (const other of this.#jobs.values()) if (other.progress.status === "NeedsDownload") other.approved = false
      await this.#deps.tools?.stop()
    }
    return { ok: true, value: job.progress }
  }

  async stopAll(projectId?: string): Promise<void> {
    for (const [id, job] of this.#jobs) {
      if (projectId && job.progress.projectId !== projectId) continue
      if (pending(job)) this.#end(job)
      this.#jobs.delete(id)
    }
    if (!projectId) await this.#turn
  }

  #end(job: Job): void {
    job.stop.abort()
    this.#show(job, { ...job.progress, status: "Stopped", secondsLeft: null })
  }

  async #source({ file, path }: CutOutInput, project: ProjectAssets): Promise<Source> {
    const { files, place } = this.#deps
    if (file) {
      const owned = identified(project, file)
      if (!owned || owned.kind !== "Clip" && owned.kind !== "Picture" && owned.kind !== "Camera") throw new FolderRefusal("Give a picture or clip of this project.")
      const source = await this.#known(owned.fingerprint)
      if (valid(source)) return source
    } else if (path) {
      const here = await place.source(path).catch(() => undefined)
      if (here) {
        const read = await files.inspect(here)
        if (read.ok && valid(read.value)) return read.value
      }
    }
    throw new FolderRefusal(SOURCE_REQUIRED)
  }

  async #known(fingerprint: string) {
    const { files } = this.#deps
    const found = (await files.here([fingerprint]))[fingerprint]
    return found && !found.isMissing ? files.open(found.id) : undefined
  }

  #start(id: string, projectId: string, source: Source, to?: string, runId?: string): Job {
    const tools = this.#deps.tools
    if (!tools) throw new FolderRefusal(UNAVAILABLE)
    const photograph = source.kind === "Picture"
    const job: Job = {
      source, to, runId, approved: false, stop: new AbortController(), measured: Promise.withResolvers<undefined>(),
      progress: { id, projectId, fileName: source.name, photograph, share: 0, secondsLeft: null, status: "Waiting" },
    }
    this.#jobs.set(id, job)
    const finished = [...this.#jobs.values()].filter(item => !pending(item))
    for (const item of finished.slice(0, -MOST_FINISHED)) this.#jobs.delete(item.progress.id)
    if (ready(tools.state, photograph)) this.#queue(job)
    else this.#show(job, { ...job.progress, status: "NeedsDownload", why: "The founder has to download the person tools first. Call this again." })
    return job
  }

  #queue(job: Job): void {
    const { id, projectId, fileName, photograph } = job.progress
    this.#show(job, { id, projectId, fileName, photograph, share: 0, status: "Waiting", secondsLeft: null })
    this.#turn = this.#turn.then(async () => {
      const { signal } = job.stop
      if (signal.aborted) return
      this.#show(job, { ...job.progress, status: "Running" })
      try {
        const models = await this.#deps.tools?.files(photograph)
        if (!models) throw new FolderRefusal("The person tools are missing. Ask the founder to install them.")
        const name = fileName.replace(/\.[^.]+$/, "").replace(/[\\/:?#\p{Cc}]/gu, "-") + (photograph ? ", cut out.png" : ", cut out.webm")
        const made = await this.#deps.place.write(name, async file => {
          await this.#draw(job, models, file)
          signal.throwIfAborted()
          return this.#keep(job, file, name)
        })
        if (!signal.aborted) this.#show(job, { ...job.progress, status: "Completed", share: 1, secondsLeft: 0, ...made })
      } catch (error) {
        if (signal.aborted) return
        this.#deps.failed(error)
        const why = error instanceof FolderRefusal ? error.message : "Couldn't cut the person out. Check that the file is here and the disk has room."
        this.#show(job, { ...job.progress, status: "Failed", secondsLeft: null, why })
      }
    })
  }

  async #draw(job: Job, models: ModelFiles, file: string): Promise<void> {
    const { source, stop: { signal } } = job
    const clip = source.kind === "Recording" ? source.facts : undefined
    const render = (useCpu: boolean) => this.#deps.engine.person({
      path: source.path, models: models.folder, photograph: models.photograph, file, useCpu,
      frameRate: clip?.frameRate ?? 1, lengthMs: clip?.lengthMs ?? 0, isHdr: clip?.isHdr ?? false,
    }, news => {
      if (!signal.aborted) this.#show(job, { ...job.progress, ...news, share: Math.min(0.99, news.share) })
    }, signal)
    try {
      await render(false)
    } catch (error) {
      // A native driver can take the process with it. Retry in a new one, on the processor alone.
      signal.throwIfAborted()
      this.#deps.failed(error)
      await render(true)
    }
  }

  async #keep({ progress: { projectId }, runId, to, stop: { signal } }: Job, from: string, name: string) {
    const { folder } = this.#deps
    const path = to ? to + "/" + name : name
    const result = runId && await folder.put({ projectId, runId, from, to }, signal)
    const sent = result && result.files[0]
    const file = sent && sent.kind === "File" ? sent : undefined
    if (runId && !file) throw new FolderRefusal("Couldn't add the finished file to the project.")
    const local = await this.#known(file?.file ?? await folder.own(projectId, from, signal))
    if (!local) throw new FolderRefusal("The new file couldn't be found.")
    return { ...file && { fileId: file.fileId }, file: answered(local), path }
  }

  #show(job: Job, progress: PersonProgress): void {
    job.progress = progress
    if (progress.secondsLeft !== null || !pending(job)) job.measured.resolve(undefined)
    this.#deps.tell({ kind: "person", ...progress })
  }
}

/** The first answer normally follows the first ten frames. A slow computer can answer sooner with progress. */
async function firstEstimate(job: Job, signal: AbortSignal): Promise<void> {
  const wait = Promise.withResolvers<undefined>()
  const done = () => wait.resolve(undefined)
  const late = setTimeout(done, MEASURE_MS)
  signal.addEventListener("abort", done, { once: true })
  try {
    await Promise.race([job.measured.promise, wait.promise])
    signal.throwIfAborted()
  } finally {
    clearTimeout(late)
    signal.removeEventListener("abort", done)
  }
}
