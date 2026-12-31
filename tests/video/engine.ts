import { mkdtemp, rename, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Worker } from "node:worker_threads"

import { test as base } from "@playwright/test"
import { ENGINE_JOBS, readNews, type EngineAnswer, type EngineOrder, type JobHears, type JobInput, type JobName, type JobNews, type JobValue, type WrittenPart } from "@workbench/video-engine"
import { serveEngine, type PiecePort } from "@workbench/video-engine/serve"

import type { ExportOrder } from "@workbench/contracts"
import type { ExportSound } from "../../apps/desktop/src/application/editor/export-sound.ts"
import { FilmSoundParts, soundFormatOf, soundPartCount } from "../../apps/desktop/src/application/editor/film-sound-parts.ts"
import type { KeptPart, PlacedPart } from "../../apps/desktop/src/application/editor/kept-parts.ts"
import { VIDEO_TOOLS_OUTPUT } from "../../packaging/video-tools/built.ts"
import { makeCameraPair, makeFilmFiles, makeRecordings, type FilmFileName, type RecordingName } from "./make-recordings.ts"
import { readTools, type Tools } from "../../packages/video-engine/src/tools.ts"

/** A stretch of a film where it was written, and how many of its pictures the film shows: all of them, unless it says so. */
export interface DrawnStretch extends WrittenPart {
  readonly file: string
  readonly frames: number
  readonly uses?: number
}

/** Pictures that a film takes as they lie in a recording. */
export interface CopiedStretch {
  readonly frames: number
  readonly copied: NonNullable<JobInput<"film">["pictures"][number]["copied"]>
}

/** What is heard in a film, by its files. */
export type HeardSound = Omit<ExportSound, "name">

/** A film whose stretches are all there. */
interface DrawnFilm extends Omit<JobInput<"film">, "pictures" | "sounds">, Pick<ExportOrder, "loudness"> {
  readonly stretches: readonly (DrawnStretch | CopiedStretch)[]
  readonly sound: readonly HeardSound[]
  readonly lengthMs: number
}

/** The video engine at work in this process, asked the way Workbench asks it. */
export class Engine {
  readonly #jobs = new Map<number, { readonly hear: (news: unknown) => void, readonly done: PromiseWithResolvers<unknown> }>()
  readonly #left: Promise<void>
  readonly #sounds = new Map<string, Map<string, KeptPart>>()
  #send: (order: EngineOrder, port?: PiecePort) => void = () => undefined
  #lastId = 0

  constructor(folder: string) {
    this.#left = serveEngine({ hear: listener => { this.#send = listener }, say: answer => this.#hear(answer), startSoundThread: () => new Worker(new URL("./sound-thread.ts", import.meta.url)) }, folder)
  }

  /** Rejects with the problem of a file that can't be used. */
  async do<Name extends JobName>(name: Name, input: JobInput<Name>, onNews?: (news: JobNews<Name>, say: (told: JobHears<Name>) => void) => void, port?: PiecePort, told: readonly JobHears<Name>[] = []): Promise<JobValue<Name>> {
    const id = ++this.#lastId
    const done = Promise.withResolvers<unknown>()
    const say = (one: JobHears<Name>) => this.#send({ id, do: "tell", with: one })
    this.#jobs.set(id, { hear: news => onNews?.(readNews(name, news), say), done })
    this.#send({ id, do: name, with: input }, port)
    for (const one of told) say(one)
    return ENGINE_JOBS[name].value.parse(await done.promise) as JobValue<Name>
  }

  /** Gives the engine a stretch as the page does: the next piece only once the one before was taken. */
  async stretch(input: JobInput<"stretch">, pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>): Promise<DrawnStretch> {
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
    return { file: input.file, frames: input.frames, ...await this.do("stretch", input, undefined, port) }
  }

  /** Makes the finished file as Workbench does once every stretch is there. The parts of the sound lie beside the video. */
  async film({ stretches, sound, loudness, lengthMs, ...film }: DrawnFilm, onNews?: (news: JobNews<"film">, say: (told: JobHears<"film">) => void) => void): Promise<void> {
    const heard = await this.sound(`${film.video}.sound`, { sound, loudness, lengthMs })
    const parts = [...stretches.flatMap((stretch, index) => "copied" in stretch ? [] : [{ what: "Picture" as const, index, ...stretch }]), ...heard.map((part, index) => ({ what: "Sound" as const, index, ...part }))]
    await this.do("film", { ...film, pictures: stretches.map(stretch => "copied" in stretch ? { frames: stretch.frames, uses: stretch.frames, copied: stretch.copied } : { frames: stretch.frames, uses: stretch.uses ?? stretch.frames }), sounds: soundPartCount(lengthMs) }, onNews, undefined, parts.map(part => ({ kind: "There", what: part.what, index: part.index, file: part.file, sha256: part.sha256 })))
  }

  /** Makes the parts of a film's sound as Workbench does, and keeps them for the next call with the same beginning of their names. */
  async sound(name: string, { sound, loudness, lengthMs, encoding }: Pick<DrawnFilm, "sound" | "loudness" | "lengthMs" | "encoding">): Promise<readonly (WrittenPart & { readonly file: string })[]> {
    const here = this.#sounds.get(name) ?? new Map<string, KeptPart>()
    this.#sounds.set(name, here)
    const parts = new FilmSoundParts({
      engine: { soundPart: job => this.do("soundPart", job) },
      kept: {
        find: key => here.get(key), unfinished: key => Promise.resolve(`${name}-${key}.part`), hold: () => () => undefined, use: () => undefined,
        forget: keys => Promise.resolve(keys.forEach(key => here.delete(key))),
        keep: async ({ key, bytes, sha256, about }) => {
          const part = { key, bytes, sha256, about, file: `${name}-${key}` }
          await rename(`${part.file}.part`, part.file)
          here.set(key, part)
          return part
        },
      },
      project: "project",
      files: { sound: index => `${name}-${index}`, move: rename },
    })
    const made: PlacedPart[] = []
    await parts.make({ sounds: sound.map(one => ({ ...one, name: `${one.path} ${one.track}` })), lengthMs, loudness, ...soundFormatOf(encoding ?? "Mp4") }, new AbortController().signal, {
      more: () => undefined, did: () => undefined, there: (index, part) => { made[index] = part }, anew: () => made.splice(0),
    })
    return made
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
