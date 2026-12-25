import { availableParallelism } from "node:os"

import { cleanVoice } from "./clean-voice.ts"
import { writeCopy } from "./copies.ts"
import { isFullDisk } from "./full-disk.ts"
import { hearRecording } from "./hear-recording.ts"
import { ENGINE_JOBS, type EngineAnswer, type EngineOrder, type JobInput, type JobName, type JobNews, type JobValue } from "./jobs.ts"
import { finishFilm } from "./join.ts"
import { lineUpFiles } from "./line-up-files.ts"
import { lufsOf } from "./loudness-check.ts"
import { writeLoudness } from "./loudness-file.ts"
import { readPicture } from "./read-picture.ts"
import { readRecording } from "./read-recording.ts"
import { readSound } from "./read-sound.ts"
import { writeReadable } from "./readable-sound.ts"
import { writeLevels, writeSound } from "./sound-levels.ts"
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

export type { PiecePort }

/** The line to the main process. */
export interface EngineLine {
  /** A stretch comes with the port for its pieces. */
  hear(listener: (order: EngineOrder, port?: PiecePort) => void): void
  say(answer: EngineAnswer): void
}

type Work = { readonly [Name in JobName]: (input: JobInput<Name>, tools: Tools, signal: AbortSignal, tell: (news: JobNews<Name>) => void, port: PiecePort | undefined) => Promise<JobValue<Name>> }

/** Works on the orders of the main process until it says to leave. Resolves once every program it started is gone. */
export async function serveEngine(line: EngineLine, toolsFolder: string): Promise<void> {
  const tools = readTools(toolsFolder)
  const stills = new Turns(STILLS_AT_ONCE)
  const work: Work = {
    read: ({ path }, programs, signal) => readRecording(path, programs, signal),
    readPicture: ({ path }, programs, signal) => readPicture(path, programs, signal),
    readSound: ({ path }, programs, signal) => readSound(path, programs, signal),
    levels: async (job, programs, signal) => {
      await writeLevels(job, programs, signal)
      return null
    },
    loudness: async (job, programs, signal) => {
      await writeLoudness(job, programs, signal)
      return null
    },
    lufs: (sound, programs, signal) => lufsOf(sound, programs, signal),
    clean: async (job, programs, signal, tell) => {
      await cleanVoice(job, programs, signal, tell)
      return null
    },
    readable: (job, programs, signal) => writeReadable(job, programs, signal),
    sound: async (job, programs, signal) => {
      await writeSound(job, programs, signal)
      return null
    },
    listen: async (job, programs, signal, tell) => {
      await hearRecording(job, new WhisperListener({ ...programs.speech, folder: programs.folder, threads: LISTENING_THREADS }), signal, tell)
      return null
    },
    lineUp: (job, programs, signal) => lineUpFiles(job, programs, signal),
    still: async (job, programs, signal) => {
      await stills.take(() => writeStill(job, programs, signal))
      return null
    },
    copy: async (job, programs, signal, tell) => {
      await writeCopy(job, programs, signal, tell)
      return null
    },
    stretch: async (job, programs, signal, _tell, port) => {
      if (!port) throw new Error("A stretch came without a port for its pieces")
      await writeStretch(job, port, programs, signal)
      return null
    },
    finish: async (job, programs, signal, tell) => {
      await finishFilm(job, programs, signal, tell)
      return null
    },
  }
  const leaving = new AbortController()
  const running = new Map<number, { readonly job: Promise<void>, readonly stop: AbortController }>()

  const answerTo = async (id: number, name: JobName, input: unknown, signal: AbortSignal, port: PiecePort | undefined): Promise<EngineAnswer> => {
    try {
      // The table pairs each name with its own schemas, which TypeScript can't follow through a variable name.
      const run = work[name] as (input: unknown, tools: Tools, signal: AbortSignal, tell: (news: unknown) => void, port: PiecePort | undefined) => Promise<unknown>
      return { kind: "done", id, value: await run(ENGINE_JOBS[name].with.parse(input), await tools, signal, news => line.say({ kind: "news", id, news }), port) }
    } catch (error) {
      if (error instanceof UnusableFile) return { kind: "refused", id, problem: error.problem }
      if (isFullDisk(error)) return { kind: "full", id }
      return { kind: "failed", id, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  await new Promise<void>(resolve => line.hear((order, port) => {
    if (order.do === "leave") {
      resolve()
      return
    }
    if (order.do === "stop") {
      running.get(order.id)?.stop.abort()
      return
    }
    const stop = new AbortController()
    const job = answerTo(order.id, order.do, order.with, AbortSignal.any([leaving.signal, stop.signal]), port).then(answer => {
      running.delete(order.id)
      line.say(answer)
    })
    running.set(order.id, { job, stop })
  }))
  leaving.abort()
  await Promise.all([...running.values()].map(({ job }) => job))
}
