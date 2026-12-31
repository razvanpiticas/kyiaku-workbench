import type { LinkEvent, LinkInput, Result, SightInput } from "@workbench/contracts"

import { soundOf, type ExportSoundParts } from "./export-sound.ts"
import type { ComparedPicture, VideoEngine } from "./video-engine.ts"

type Event = Extract<LinkEvent, { kind: "agentSight" | "agentCompare" | "agentCheck" | "agentHear" }>
type Done = LinkInput<"sight.done">
type PageResult = { drawn: Done } | { why: string }
type Comparison = Extract<SightInput, { action: "compare_pictures" }>["input"]
type Hearing = Extract<SightInput, { action: "hear_video" }>["input"]

export interface SightAnswer {
  readonly report: object
  readonly pngs: readonly Uint8Array[]
}

/** The product never handles a disk path. Only an agent on this computer may name an input or a destination. */
export interface SightFiles {
  source(path: string): Promise<string>
  /** Drawn sides of a comparison are private inputs. Only the three-panel result is kept. */
  temporary<T>(use: (folder: string) => Promise<T>): Promise<T>
  destination(into: string | undefined, request: string, index: number): Promise<string>
  put(path: string, png: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<boolean>
  thumbnail(path: string): Promise<Uint8Array | undefined>
}

interface Dependencies extends ExportSoundParts {
  readonly tell: (event: Event) => void
  readonly changed: () => void
  readonly newId: () => string
  readonly disk: SightFiles
  readonly failed: (error: unknown) => void
  readonly engine: ExportSoundParts["engine"] & Pick<VideoEngine, "compare" | "hear">
}

interface Asked {
  event: Event
  stop: AbortController
  into: string | undefined
  files: Map<number, string>
  writing: Set<number>
  pending: Set<Promise<boolean>>
  ended: (answer: PageResult) => void
}

class NotSeen extends Error {}

const refused = (reason: string): Result<never> => ({ ok: false, error: { code: "invalid", reason, recovery: "review" } })
const pictureAt = (asked: Asked, index: number): string => {
  const file = asked.files.get(index)
  if (!file) throw new NotSeen("A picture did not arrive. Ask again.")
  return file
}

export function needsPage({ input }: SightInput): boolean {
  if ("one" in input) return "projectId" in input.one || "projectId" in input.other
  return !!input.projectId
}

/** One request lasts as long as its caller, including a large sheet or a check across a whole film. */
export class AgentSight {
  readonly #deps: Dependencies
  readonly #asked = new Map<string, Asked>()

  constructor(deps: Dependencies) {
    this.#deps = deps
  }

  get isLooking(): boolean {
    return this.#asked.size > 0
  }

  async inspect(task: SightInput, signal: AbortSignal): Promise<Result<SightAnswer>> {
    try {
      signal.throwIfAborted()
      return { ok: true, value: await this.#do(task, signal) }
    } catch (error) {
      if (signal.aborted) return refused("The request was stopped.")
      if (error instanceof NotSeen) return refused(error.message)
      this.#deps.failed(error)
      return refused("This computer couldn't finish the request. Check the files, the free space and the video tools.")
    }
  }

  async #do(task: SightInput, signal: AbortSignal): Promise<SightAnswer> {
    const request = this.#deps.newId()
    switch (task.action) {
      case "compare_pictures": return needsPage(task)
        ? this.#deps.disk.temporary(folder => this.#compare(task.input, signal, folder))
        : this.#compare(task.input, signal)
      case "hear_video": return this.#hear(task.input, signal)
      case "see_video": {
        const { into, ...input } = task.input
        const { asked, drawn } = await this.#ask({ kind: "agentSight", request, ...input }, into, signal)
        if (!drawn.moments?.length) throw new NotSeen("No moments were drawn. Ask at a time inside the video.")
        const moments = drawn.moments.map(({ picture, ...rest }) => ({ ...rest, file: pictureAt(asked, picture) }))
        return this.#show({ moments }, moments.map(moment => moment.file))
      }
      case "check_video": {
        const { asked, drawn } = await this.#ask({ kind: "agentCheck", request, ...task.input }, undefined, signal)
        if (!drawn.findings) throw new NotSeen("The check did not finish. Ask again.")
        const all = drawn.findings.map(({ picture, ...part }) => ({ ...part, file: picture === undefined ? null : pictureAt(asked, picture) }))
        const report = { findings: all.filter(item => !item.isMeant), meant: all.filter(item => item.isMeant) }
        return this.#show(report, all.flatMap(item => item.file ? [item.file] : []))
      }
    }
  }

  async #hear({ projectId, elementId, file, fromMs, toMs }: Hearing, signal: AbortSignal): Promise<SightAnswer> {
    const { engine, disk, newId } = this.#deps
    if (file) return { report: await engine.hear({ file: await disk.source(file), fromMs, toMs }, signal), pngs: [] }
    if (!projectId) throw new NotSeen("Name a project or a file.")
    const { drawn: { hear } } = await this.#ask({ kind: "agentHear", request: newId(), projectId, elementId, fromMs, toMs }, undefined, signal)
    if (!hear) throw new NotSeen("No sound arrived for this video. Check its files.")
    const { sound, ...rest } = hear
    const sounds = await soundOf(sound, this.#deps, signal)
    return { report: await engine.hear({ ...rest, sounds, fromMs, toMs }, signal), pngs: [] }
  }

  async #side(side: Comparison["one"], signal: AbortSignal, folder?: string): Promise<ComparedPicture[]> {
    if ("picture" in side) return [{ path: await this.#deps.disk.source(side.picture) }]
    if ("video" in side) {
      const path = await this.#deps.disk.source(side.video)
      return side.momentsMs.map(atMs => ({ path, atMs }))
    }
    const { asked, drawn } = await this.#ask({ kind: "agentCompare", request: this.#deps.newId(), ...side }, folder, signal)
    if (drawn.moments?.length !== side.momentsMs.length) throw new NotSeen("Some of the pictures did not arrive. Ask again.")
    return drawn.moments.map(({ picture }) => ({ path: pictureAt(asked, picture) }))
  }

  async #compare({ one, other, into }: Comparison, signal: AbortSignal, folder?: string): Promise<SightAnswer> {
    const a = await this.#side(one, signal, folder)
    const b = await this.#side(other, signal, folder)
    if (a.length !== b.length && a.length !== 1 && b.length !== 1) throw new NotSeen("Ask for the same number of moments on each side.")
    const jobs = []
    const request = this.#deps.newId()
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      signal.throwIfAborted()
      const left = a[index % a.length]
      const right = b[index % b.length]
      if (!left || !right) throw new NotSeen("Name both pictures to compare.")
      const file = await this.#deps.disk.destination(into, request, index)
      jobs.push({ one: left, other: right, file })
    }
    const results = await this.#deps.engine.compare(jobs, signal)
    if (results.length !== jobs.length) throw new NotSeen("Some of the pictures could not be compared.")
    const pairs = jobs.map(({ file }, index) => ({ file, ...results[index] }))
    return this.#show({ pairs }, pairs.map(pair => pair.file))
  }

  async #show(report: object, paths: readonly string[]): Promise<SightAnswer> {
    const pngs: Uint8Array[] = []
    for (const path of new Set(paths)) {
      const bytes = await this.#deps.disk.thumbnail(path)
      if (bytes) pngs.push(bytes)
      if (pngs.length === 10) break
    }
    return { report, pngs }
  }

  async #ask(event: Event, into: string | undefined, signal: AbortSignal): Promise<{ asked: Asked, drawn: Done }> {
    signal.throwIfAborted()
    const { promise, resolve } = Promise.withResolvers<PageResult>()
    const asked: Asked = { event, stop: new AbortController(), into, files: new Map(), writing: new Set(), pending: new Set(), ended: resolve }
    const stop = () => resolve({ why: "The request was stopped." })
    this.#asked.set(event.request, asked)
    signal.addEventListener("abort", stop, { once: true })
    this.#deps.changed()
    try {
      this.#deps.tell(event)
      const result = await promise
      if ("why" in result) throw new NotSeen(result.why)
      return { asked, drawn: result.drawn }
    } finally {
      signal.removeEventListener("abort", stop)
      this.#asked.delete(asked.event.request)
      this.#deps.changed()
      // An interrupted upload must relinquish its file before the comparison folder goes.
      asked.stop.abort()
      if (asked.pending.size) await Promise.allSettled(asked.pending)
    }
  }

  /** Every upload goes straight to disk and finishes before the page receives its answer. */
  async take(request: string, index: number, png: ReadableStream<Uint8Array>): Promise<boolean> {
    const asked = this.#asked.get(request)
    if (!asked || asked.event.kind === "agentHear" || asked.writing.has(index) || asked.files.has(index)) return false
    asked.writing.add(index)
    const writing = this.#write(asked, request, index, png, asked.stop.signal)
    asked.pending.add(writing)
    try {
      return await writing
    } finally {
      asked.pending.delete(writing)
      if (asked.event.request === request) asked.writing.delete(index)
    }
  }

  async #write(asked: Asked, request: string, index: number, png: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<boolean> {
    const path = await this.#deps.disk.destination(asked.into, request, index)
    if (signal.aborted || !await this.#deps.disk.put(path, png, signal) || signal.aborted || asked.event.request !== request) return false
    asked.files.set(index, path)
    return true
  }

  done(drawn: Done): boolean {
    const asked = this.#asked.get(drawn.request)
    if (!asked || asked.writing.size) return false
    asked.ended({ drawn })
    return true
  }

  failed({ request, why }: LinkInput<"sight.failed">): boolean {
    const asked = this.#asked.get(request)
    asked?.ended({ why })
    return !!asked
  }

  pageCame(): void {
    for (const asked of [...this.#asked.values()]) {
      // The new page begins again. Files already delivered remain available to the caller.
      this.#asked.delete(asked.event.request)
      asked.stop.abort()
      asked.stop = new AbortController()
      asked.files.clear()
      asked.writing.clear()
      asked.event = { ...asked.event, request: this.#deps.newId() }
      this.#asked.set(asked.event.request, asked)
      this.#deps.tell(asked.event)
    }
  }
}
