import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { test as base } from "@playwright/test"
import { ENGINE_JOBS, readNews, type EngineAnswer, type EngineOrder, type JobInput, type JobName, type JobNews, type JobValue } from "@workbench/video-engine"
import { serveEngine, type PiecePort } from "@workbench/video-engine/serve"

import { VIDEO_TOOLS_OUTPUT } from "../../packaging/video-tools/built.ts"
import { makeCameraPair, makeFilmFiles, makeRecordings, type FilmFileName, type RecordingName } from "./make-recordings.ts"
import { readTools, type Tools } from "../../packages/video-engine/src/tools.ts"

/** The video engine at work in this process, asked the way Workbench asks it. */
export class Engine {
  readonly #jobs = new Map<number, { readonly hear: (news: unknown) => void, readonly done: PromiseWithResolvers<unknown> }>()
  readonly #left: Promise<void>
  #send: (order: EngineOrder, port?: PiecePort) => void = () => undefined
  #lastId = 0

  constructor(folder: string) {
    this.#left = serveEngine({ hear: listener => { this.#send = listener }, say: answer => this.#hear(answer) }, folder)
  }

  /** Rejects with the problem of a file that can't be used. */
  async do<Name extends JobName>(name: Name, input: JobInput<Name>, onNews?: (news: JobNews<Name>) => void, port?: PiecePort): Promise<JobValue<Name>> {
    const id = ++this.#lastId
    const done = Promise.withResolvers<unknown>()
    this.#jobs.set(id, { hear: news => onNews?.(readNews(name, news)), done })
    this.#send({ id, do: name, with: input }, port)
    return ENGINE_JOBS[name].value.parse(await done.promise) as JobValue<Name>
  }

  /** Gives the engine a stretch as the page does: the next piece only once the one before was taken. */
  async stretch(input: JobInput<"stretch">, pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>): Promise<void> {
    let taken: () => void = () => undefined
    const port: PiecePort = {
      hear: (take, ended) => void (async () => {
        for await (const piece of pieces) {
          const answer = new Promise<void>(resolve => { taken = resolve })
          take(piece)
          await answer
        }
        ended()
      })(),
      taken: () => taken(),
      close: () => undefined,
    }
    await this.do("stretch", input, undefined, port)
  }

  async leave(): Promise<void> {
    this.#send({ do: "leave" })
    await this.#left
  }

  #hear(answer: EngineAnswer): void {
    const job = this.#jobs.get(answer.id)
    if (answer.kind === "news") job?.hear(answer.news)
    else if (answer.kind === "done") job?.done.resolve(answer.value)
    else job?.done.reject(new Error(answer.kind === "refused" ? answer.problem : answer.kind === "full" ? "FullDisk" : answer.reason))
  }
}

interface Shared {
  /** The tools that `pnpm video-tools` made here. */
  readonly tools: Tools
  /** The path of each made recording. They are made once and kept. */
  readonly recordings: Record<RecordingName, string>
  /** The same for the other files of a video: songs, a short sound and pictures. */
  readonly filmFiles: Record<FilmFileName, string>
  /** A recording of 31 minutes and the file of its camera. */
  readonly cameraPair: Awaited<ReturnType<typeof makeCameraPair>>
  readonly engine: Engine
}

export const test = base.extend<{ readonly folder: string }, Shared>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern.
  tools: [async ({}, use) => { await use(await readTools(join(VIDEO_TOOLS_OUTPUT, "video-tools"))) }, { scope: "worker" }],
  // The first run makes them, which takes a minute.
  recordings: [async ({ tools }, use) => { await use(await makeRecordings(tools.ffmpeg)) }, { scope: "worker", timeout: 300_000 }],
  filmFiles: [async ({ tools }, use) => { await use(await makeFilmFiles(tools.ffmpeg)) }, { scope: "worker", timeout: 300_000 }],
  // The first run makes them, which takes four minutes on a quiet computer.
  cameraPair: [async ({ tools }, use) => { await use(await makeCameraPair(tools.ffmpeg)) }, { scope: "worker", timeout: 900_000 }],
  engine: [async ({ tools }, use) => {
    const engine = new Engine(tools.folder)
    await use(engine)
    await engine.leave()
  }, { scope: "worker" }],
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern.
  folder: async ({}, use) => {
    const folder = await mkdtemp(join(tmpdir(), "workbench-video-"))
    await use(folder)
    await rm(folder, { recursive: true, force: true })
  },
})

export { expect } from "@playwright/test"
