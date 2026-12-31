import type { HeardPart, LineUp } from "@workbench/contracts"
import { effectMemory, ENGINE_JOBS, engineAnswerSchema, readNews, type EngineOrder, type JobHears, type JobInput, type JobName, type JobNews, type JobValue } from "@workbench/video-engine"
import { utilityProcess, type MessagePortMain, type UtilityProcess } from "electron"

import { FullDisk, UnusableRecording, type CheckJob, type CleanJob, type FilmCheck, type FilmJob, type FilmNews, type FilmWriting, type LineUpJob, type PictureFacts, type PictureTaker, type RecordingFacts, type SoundFacts, type SoundPartFacts, type SoundPartJob, type SoundPlace, type StretchJob, type StretchTaker, type VideoEngine, type WrittenPart } from "../../application/editor/video-engine.ts"
import { PlainError } from "../safe-cause.ts"
import type { CompareJob, HearJob } from "../../application/editor/video-engine.ts"
import { PieceSender, wayForPieces } from "./stretch-ports.ts"

/** How long the engine may take to end its programs before it is ended itself. */
const LEAVE_MS = 5_000

interface EngineProcessDependencies {
  /** The file of the engine's program. */
  readonly entry: string
  /** The folder of the installed video tools. */
  readonly tools: () => Promise<string | undefined>
}

interface Waiting {
  readonly name: JobName
  readonly hear: (news: unknown) => void
  readonly done: PromiseWithResolvers<unknown>
}

interface JobOptions<Name extends JobName> {
  /** Stops the job. It then rejects once its programs are gone. */
  readonly signal?: AbortSignal
  readonly onNews?: (news: JobNews<Name>) => void
  /** Hands out the way to tell the job something, as soon as it runs. */
  readonly onLine?: (tell: (told: JobHears<Name>) => void) => void
  /** Goes to the engine with the job. */
  readonly port?: MessagePortMain
}

/** One run of the engine. */
interface Running {
  readonly process: UtilityProcess
  /** The folder of the video tools that it works with. */
  readonly tools: string
  readonly waiting: Map<number, Waiting>
  readonly gone: Promise<undefined>
}

/**
 * The video engine in a process of its own, so that neither a heavy file nor a crash holds up the window. It starts with
 * the first job. One that ended unexpectedly fails its jobs, and the next job starts a new one.
 */
export class EngineProcess implements VideoEngine {
  readonly #deps: EngineProcessDependencies
  #running: Running | undefined
  #starting: Promise<Running> | undefined
  #lastId = 0

  constructor(deps: EngineProcessDependencies) {
    this.#deps = deps
  }

  /** The folder of the video tools that it works with. Newer ones may be there already: it takes them with its next start. */
  async toolsFolder(): Promise<string | undefined> {
    const running = this.#running ?? await this.#starting?.catch(() => undefined)
    return running?.tools ?? await this.#deps.tools()
  }

  read(path: string): Promise<RecordingFacts> {
    return this.#ask("read", { path })
  }

  readPicture(path: string): Promise<PictureFacts> {
    return this.#ask("readPicture", { path })
  }

  readSound(path: string): Promise<SoundFacts> {
    return this.#ask("readSound", { path })
  }

  async writeLevels(job: JobInput<"levels">): Promise<void> {
    await this.#ask("levels", job)
  }

  async writeLoudness(job: JobInput<"loudness">): Promise<void> {
    await this.#ask("loudness", job)
  }

  lufs(sound: SoundPlace, signal: AbortSignal): Promise<number | null> {
    return this.#ask("lufs", sound, { signal })
  }

  compare(jobs: CompareJob[], signal: AbortSignal): Promise<object[]> {
    return this.#ask("compare", jobs, { signal })
  }

  hear(job: HearJob, signal: AbortSignal): Promise<object> {
    return this.#ask("hear", job, { signal })
  }

  async bands(job: JobInput<"bands">, onShare: (share: number) => void, signal: AbortSignal): Promise<void> {
    await this.#ask("bands", job, { signal, onNews: onShare })
  }

  async beats(job: JobInput<"beats">, signal: AbortSignal): Promise<void> {
    await this.#ask("beats", job, { signal })
  }

  async makeSound(job: JobInput<"makeSound">, onShare: (share: number) => void, signal: AbortSignal): Promise<void> {
    await this.#ask("makeSound", job, { signal, onNews: onShare })
  }

  async cleanVoice(job: CleanJob, onShare: (share: number) => void, signal: AbortSignal): Promise<void> {
    await this.#ask("clean", job, { signal, onNews: onShare })
  }

  writeReadable(job: JobInput<"readable">): Promise<boolean> {
    return this.#ask("readable", job)
  }

  async writeSound(job: JobInput<"sound">): Promise<void> {
    await this.#ask("sound", job)
  }

  async listen(job: JobInput<"listen">, onPart: (part: HeardPart) => void, signal: AbortSignal): Promise<void> {
    await this.#ask("listen", job, { signal, onNews: onPart })
  }

  lineUp(job: LineUpJob, signal: AbortSignal): Promise<LineUp> {
    return this.#ask("lineUp", job, { signal })
  }

  async copy(job: JobInput<"copy">, onPart: (part: number) => void, signal: AbortSignal): Promise<void> {
    await this.#ask("copy", job, { signal, onNews: onPart })
  }

  async writeStill(job: JobInput<"still">): Promise<void> {
    await this.#ask("still", job)
  }

  writePictures(job: JobInput<"pictures">): Promise<boolean> {
    return this.#ask("pictures", job)
  }

  takeEncoded(job: StretchJob, signal: AbortSignal): StretchTaker {
    const { engine, giver } = wayForPieces()
    const written = this.#writeStretch({ ...job, comesAs: { kind: "Encoded" } }, engine, signal)
    const sender = new PieceSender(giver)
    return { give: async piece => { await Promise.race([sender.give(piece), written]) }, end: () => sender.close(), written }
  }

  takePictures({ bitsPerSecond, givesWay, ...job }: StretchJob & { readonly bitsPerSecond: number, readonly givesWay: boolean }, signal: AbortSignal): PictureTaker {
    const { engine, giver } = wayForPieces()
    return { port: giver, written: this.#writeStretch({ ...job, comesAs: { kind: "Pictures", bitsPerSecond, givesWay } }, engine, signal) }
  }

  soundPart(job: SoundPartJob, signal: AbortSignal): Promise<SoundPartFacts> {
    return this.#ask("soundPart", job, { signal })
  }

  effectMemoryMs(effects: NonNullable<SoundPartJob["effects"]>): number {
    return Math.ceil(effectMemory(effects) / 48)
  }

  film(job: FilmJob, onNews: (news: FilmNews) => void, signal: AbortSignal): FilmWriting {
    const { promise: line, resolve } = Promise.withResolvers<(told: JobHears<"film">) => void>()
    const written = this.#ask(job.encoding && job.encoding !== "Mp4" ? "join" : "film", job, { signal, onNews, onLine: resolve }).then(() => undefined)
    // Whoever waits for the file hears of a fault, also when that comes before.
    written.catch(() => undefined)
    const say = (told: JobHears<"film">) => void line.then(tell => tell(told))
    return { there: part => say({ kind: "There", ...part }), soundAnew: () => say({ kind: "SoundAnew" }), written }
  }

  fits(job: JobInput<"fits">): Promise<boolean> {
    return this.#ask("fits", job)
  }

  /** Run in a separate process. Aborting can then stop even an inference inside the native runtime. */
  async person(job: JobInput<"person">, onNews: (news: JobNews<"person">) => void, signal: AbortSignal): Promise<void> {
    const worker = new EngineProcess(this.#deps)
    const stop = () => { void worker.stop() }
    signal.throwIfAborted()
    signal.addEventListener("abort", stop, { once: true })
    try {
      await worker.#ask("person", job, { signal, onNews })
    } finally {
      signal.removeEventListener("abort", stop)
      await worker.stop()
    }
  }

  check(job: CheckJob, signal: AbortSignal): Promise<FilmCheck> {
    return this.#ask("check", job, { signal })
  }

  /** Ends the engine with every program it started, so the folder of the video tools is free. The next job starts it again. */
  async stop(): Promise<void> {
    // One that couldn't start has nothing to end. Whoever asked for it hears why.
    await this.#starting?.catch(() => undefined)
    const running = this.#running
    if (!running) return
    this.#running = undefined
    const late = setTimeout(() => running.process.kill(), LEAVE_MS)
    send(running, { do: "leave" })
    await running.gone
    clearTimeout(late)
  }

  async #ask<Name extends JobName>(name: Name, input: JobInput<Name>, { signal, onNews, onLine, port }: JobOptions<Name> = {}): Promise<JobValue<Name>> {
    const running = this.#running ?? await (this.#starting ??= this.#start().finally(() => { this.#starting = undefined }))
    const id = ++this.#lastId
    signal?.throwIfAborted()
    const done = Promise.withResolvers<unknown>()
    const hear = (news: unknown) => onNews?.(readNews(name, news))
    const stop = () => send(running, { id, do: "stop" })
    running.waiting.set(id, { name, hear, done })
    send(running, { id, do: name, with: input }, port)
    onLine?.(told => send(running, { id, do: "tell", with: told }))
    signal?.addEventListener("abort", stop, { once: true })
    try {
      // The table pairs each name with its own schema, which TypeScript can't follow through a type parameter.
      return ENGINE_JOBS[name].value.parse(await done.promise) as JobValue<Name>
    } catch (error) {
      signal?.throwIfAborted()
      throw error
    } finally {
      signal?.removeEventListener("abort", stop)
    }
  }

  #writeStretch(job: JobInput<"stretch">, port: MessagePortMain, signal: AbortSignal): Promise<WrittenPart> {
    const written = this.#ask("stretch", job, { signal, port })
    // Whoever gave the pieces hears of a fault. One who left already doesn't.
    written.catch(() => undefined)
    return written
  }

  async #start(): Promise<Running> {
    const tools = await this.#deps.tools()
    if (tools === undefined) throw new PlainError("The video engine was asked before the video tools were installed")
    const engine = utilityProcess.fork(this.#deps.entry, [tools], { serviceName: "Workbench video engine" })
    const gone = Promise.withResolvers<undefined>()
    const running: Running = { process: engine, tools, waiting: new Map(), gone: gone.promise }
    this.#running = running
    engine.on("message", message => hear(running, message))
    engine.once("exit", () => {
      if (this.#running === running) this.#running = undefined
      for (const { done } of running.waiting.values()) done.reject(new PlainError("The video engine ended before its job was done"))
      gone.resolve(undefined)
    })
    return running
  }
}

/** What the engine says of a fault may name a file, so the log gets only the name: which job it was. */
class JobFailed extends Error {
  constructor(job: JobName, reason: string) {
    super(`The video engine couldn't do "${job}": ${reason}`)
    this.name = `JobFailed ${job}`
  }
}

function send({ process: engine }: Running, order: EngineOrder, port?: MessagePortMain): void {
  engine.postMessage(order, port && [port])
}

function hear({ waiting }: Running, message: unknown): void {
  const answer = engineAnswerSchema.parse(message)
  const job = waiting.get(answer.id)
  if (!job) return
  if (answer.kind === "news") {
    job.hear(answer.news)
    return
  }
  waiting.delete(answer.id)
  if (answer.kind === "done") job.done.resolve(answer.value)
  else if (answer.kind === "refused") job.done.reject(new UnusableRecording(answer.problem))
  else if (answer.kind === "full") job.done.reject(new FullDisk(`The video engine found no room for "${job.name}"`))
  else job.done.reject(new JobFailed(job.name, answer.reason))
}
