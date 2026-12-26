import type { MessagePort, Worker } from "node:worker_threads"

import type { JobInput, JobValue, SoundPlace } from "./jobs.ts"
import { writeSoundPart, type SoundPartJob } from "./sound-part.ts"
import { SOUND_PARTS_AT_ONCE } from "./sound-parts-at-once.ts"
import { readingOf, type SoundReading } from "./sound-reading.ts"
import type { Tools } from "./tools.ts"
import { Turns } from "./turns.ts"

type SoundPart = JobValue<"soundPart">

type WorkerOrder = { readonly do: "make", readonly job: SoundPartJob, readonly tools: Tools } | { readonly do: "stop" }
type WorkerAnswer = { readonly part: SoundPart } | { readonly reason: string }

/** Makes the parts of a film's sound, several at once: each is mixed in a thread of its own. The threads are there only as long as somebody waits for a part. */
export class SoundWorkers {
  readonly #start: () => Worker
  readonly #turns = new Turns(SOUND_PARTS_AT_ONCE)
  readonly #resting: Worker[] = []
  /** How each sound is read, which a film's parts ask again and again. */
  readonly #readings = new Map<string, Promise<SoundReading | undefined>>()
  #wanted = 0

  /** @param start Starts a thread that calls `serveSoundParts`. */
  constructor(start: () => Worker) {
    this.#start = start
  }

  async make({ sounds, ...job }: JobInput<"soundPart">, tools: Tools, signal: AbortSignal): Promise<SoundPart> {
    this.#wanted += 1
    try {
      return await this.#turns.take(async () => {
        signal.throwIfAborted()
        // One that can't be read is silent, as it is in the preview.
        const readable = await Promise.all(sounds.map(async sound => {
          const reading = await this.#readingOf(sound, tools, signal)
          return reading ? [{ ...sound, reading }] : []
        }))
        return this.#makeIn(this.#resting.pop() ?? this.#start(), { ...job, sounds: readable.flat() }, tools, signal)
      })
    } finally {
      this.#wanted -= 1
      if (this.#wanted === 0) this.#rest()
    }
  }

  async #makeIn(worker: Worker, job: SoundPartJob, tools: Tools, signal: AbortSignal): Promise<SoundPart> {
    signal.throwIfAborted()
    const answered = Promise.withResolvers<WorkerAnswer>()
    const stop = () => worker.postMessage({ do: "stop" } satisfies WorkerOrder)
    const gone = () => answered.reject(new Error("A thread that mixes sounds ended before its part was made"))
    worker.once("message", answered.resolve).once("error", answered.reject).once("exit", gone)
    signal.addEventListener("abort", stop, { once: true })
    try {
      worker.postMessage({ do: "make", job, tools } satisfies WorkerOrder)
      const answer = await answered.promise
      this.#resting.push(worker)
      signal.throwIfAborted()
      if ("reason" in answer) throw new Error(answer.reason)
      return answer.part
    } finally {
      signal.removeEventListener("abort", stop)
      worker.off("message", answered.resolve).off("error", answered.reject).off("exit", gone)
    }
  }

  #readingOf({ path, kind, track }: SoundPlace, tools: Tools, signal: AbortSignal): Promise<SoundReading | undefined> {
    const name = JSON.stringify([path, kind, track])
    const reading = this.#readings.get(name) ?? readingOf({ path, kind, track }, tools, signal)
    this.#readings.set(name, reading)
    return reading
  }

  /** Later another file may lie in the same place. */
  #rest(): void {
    this.#readings.clear()
    for (const worker of this.#resting.splice(0)) void worker.terminate()
  }
}

/** The work of one thread of `SoundWorkers`. */
export function serveSoundParts(line: MessagePort): void {
  let stopped = new AbortController()
  line.on("message", (order: WorkerOrder) => {
    if (order.do === "stop") {
      stopped.abort(new Error("Nobody waits for this part of a sound any more"))
      return
    }
    stopped = new AbortController()
    const say = (answer: WorkerAnswer) => line.postMessage(answer)
    writeSoundPart(order.job, order.tools, stopped.signal).then(part => say({ part }), (error: unknown) => say({ reason: error instanceof Error ? error.message : String(error) }))
  })
}
