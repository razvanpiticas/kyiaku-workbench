import { availableParallelism } from "node:os"
import type { Worker } from "node:worker_threads"

import { cleanVoice } from "./clean-voice.ts"
import { writeBands } from "./bands.ts"
import { writeBeats } from "./beats.ts"
import { comparePictures } from "./compare.ts"
import { hearFile } from "./hear-file-job.ts"
import { writeCopy } from "./copies.ts"
import { tryEncoding } from "./export-kinds.ts"
import { checkFilm } from "./film-check.ts"
import { writeFilm } from "./film-writer.ts"
import { isFullDisk } from "./full-disk.ts"
import { hearRecording } from "./hear-recording.ts"
import { ENGINE_JOBS, readTold, type EngineAnswer, type EngineOrder, type JobHears, type JobInput, type JobName, type JobNews, type JobValue } from "./jobs.ts"
import { lineUpFiles } from "./line-up-files.ts"
import { lufsOf } from "./loudness-check.ts"
import { writeLoudness } from "./loudness-file.ts"
import { writePictureIndex } from "./picture-index.ts"
import { cutOutPerson } from "./person.ts"
import { readPicture } from "./read-picture.ts"
import { readRecording } from "./read-recording.ts"
import { readSound } from "./read-sound.ts"
import { writeReadable } from "./readable-sound.ts"
import { writeLevels, writeSound } from "./sound-levels.ts"
import { changeSound } from "./sound-speed.ts"
import { serveSoundParts, SoundWorkers } from "./sound-workers.ts"
import { writeStill } from "./stills.ts"
import { writeStretch, type PiecePort } from "./stretch-intake.ts"
import { readTools, type Tools } from "./tools.ts"
import { Turns } from "./turns.ts"
import { UnusableFile } from "./unusable-file.ts"
import { WhisperListener } from "./whisper-listener.ts"

/** A timeline asks for dozens of stills at once, and each starts a program. */
const STILLS_AT_ONCE = 2
/** More are no faster: two threads share one core. The founder plays and cuts meanwhile. */
const LISTENING_THREADS = Math.max(1, Math.floor(availableParallelism() / 2))

export { serveSoundParts, type PiecePort }

/** The line to the main process. */
export interface EngineLine {
  /** A stretch comes with the port for its pieces. */
  hear(listener: (order: EngineOrder, port?: PiecePort) => void): void
  say(answer: EngineAnswer): void
  /** Starts a thread that calls `serveSoundParts`. Only the program itself knows where its own code lies. */
  startSoundThread(): Worker
}

/** What a job has beside its order while it runs. */
interface Line<News, Told> {
  readonly tell: (news: News) => void
  /** Calls the listener with everything the job is told, from its beginning on. */
  readonly hear: (listener: (told: Told) => void) => void
  readonly port: PiecePort | undefined
}

type Work = { readonly [Name in JobName]: (input: JobInput<Name>, tools: Tools, signal: AbortSignal, line: Line<JobNews<Name>, JobHears<Name>>) => Promise<JobValue<Name>> }

/** Works on the orders of the main process until it says to leave. Resolves once every program it started is gone. */
export async function serveEngine({ hear, say, startSoundThread }: EngineLine, toolsFolder: string): Promise<void> {
  const tools = readTools(toolsFolder)
  const stills = new Turns(STILLS_AT_ONCE)
  const sounds = new SoundWorkers(startSoundThread)
  const work: Work = {
    person: async (job, programs, signal, { tell }) => {
      await cutOutPerson(job, programs, signal, tell)
      return null
    },
    read: ({ path }, programs, signal) => readRecording(path, programs, signal),
    readPicture: ({ path }, programs, signal) => readPicture(path, programs, signal),
    readSound: ({ path }, programs, signal) => readSound(path, programs, signal),
    compare: comparePictures,
    hear: hearFile,
    bands: async (job, programs, signal, { tell }) => {
      await writeBands(job, programs, signal, tell)
      return null
    },
    beats: (job, _programs, signal) => writeBeats(job, signal),
    makeSound: async (job, programs, signal, { tell }) => {
      await changeSound(job, programs, signal, tell)
      return null
    },
    levels: async (job, programs, signal) => {
      await writeLevels(job, programs, signal)
      return null
    },
    loudness: async (job, programs, signal) => {
      await writeLoudness(job, programs, signal)
      return null
    },
    lufs: (sound, programs, signal) => lufsOf(sound, programs, signal),
    clean: async (job, programs, signal, { tell }) => {
      await cleanVoice(job, programs, signal, tell)
      return null
    },
    readable: (job, programs, signal) => writeReadable(job, programs, signal),
    sound: async (job, programs, signal) => {
      await writeSound(job, programs, signal)
      return null
    },
    listen: async (job, programs, signal, { tell }) => {
      await hearRecording(job, new WhisperListener({ ...programs.speech, folder: programs.folder, threads: LISTENING_THREADS }), signal, tell)
      return null
    },
    lineUp: (job, programs, signal) => lineUpFiles(job, programs, signal),
    still: async (job, programs, signal) => {
      await stills.take(() => writeStill(job, programs, signal))
      return null
    },
    copy: async (job, programs, signal, { tell }) => {
      await writeCopy(job, programs, signal, tell)
      return null
    },
    pictures: (job, programs, signal) => writePictureIndex(job, programs, signal),
    stretch: async (job, programs, signal, { port }) => {
      if (!port) throw new Error("A stretch came without a port for its pieces")
      return writeStretch(job, port, programs, signal)
    },
    soundPart: (job, programs, signal) => sounds.make(job, programs, signal),
    film: async (job, programs, signal, { tell, hear }) => {
      await writeFilm(job, hear, programs, signal, tell)
      return null
    },
    join: async (job, programs, signal, { tell, hear }) => {
      await writeFilm(job, hear, programs, signal, tell)
      return null
    },
    check: (job, programs, signal) => checkFilm(job, programs, signal),
    fits: tryEncoding,
  }
  const leaving = new AbortController()
  const running = new Map<number, { readonly job: Promise<void>, readonly stop: AbortController, readonly told: Told }>()

  const answerTo = async (id: number, name: JobName, input: unknown, signal: AbortSignal, line: Pick<Line<unknown, unknown>, "hear" | "port">): Promise<EngineAnswer> => {
    try {
      // The table pairs each name with its own schemas, which TypeScript can't follow through a variable name.
      const run = work[name] as (input: unknown, tools: Tools, signal: AbortSignal, line: Line<unknown, unknown>) => Promise<unknown>
      return { kind: "done", id, value: await run(ENGINE_JOBS[name].with.parse(input), await tools, signal, { ...line, tell: news => say({ kind: "news", id, news }) }) }
    } catch (error) {
      if (error instanceof UnusableFile) return { kind: "refused", id, problem: error.problem }
      if (isFullDisk(error)) return { kind: "full", id }
      return { kind: "failed", id, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  await new Promise<void>(resolve => hear((order, port) => {
    if (order.do === "leave") {
      resolve()
      return
    }
    if (order.do === "stop") {
      running.get(order.id)?.stop.abort()
      return
    }
    if (order.do === "tell") {
      running.get(order.id)?.told.add(order.with)
      return
    }
    const stop = new AbortController()
    const told = new Told(order.do)
    const job = answerTo(order.id, order.do, order.with, AbortSignal.any([leaving.signal, stop.signal]), { hear: listener => told.hear(listener), port }).then(answer => {
      running.delete(order.id)
      say(answer)
    })
    running.set(order.id, { job, stop, told })
  }))
  leaving.abort()
  await Promise.all([...running.values()].map(({ job }) => job))
}

/** What one job is told. It may come before the job listens. */
class Told {
  readonly #name: JobName
  #early: unknown[] = []
  #listener: ((told: unknown) => void) | undefined

  constructor(name: JobName) {
    this.#name = name
  }

  add(told: unknown): void {
    const read = readTold(this.#name, told)
    if (this.#listener) this.#listener(read)
    else this.#early.push(read)
  }

  hear(listener: (told: unknown) => void): void {
    this.#listener = listener
    for (const told of this.#early) listener(told)
    this.#early = []
  }
}
