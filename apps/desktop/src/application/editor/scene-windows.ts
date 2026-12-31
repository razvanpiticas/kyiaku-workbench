import type { LinkEvent, LinkValue } from "@workbench/contracts"

import type { LocalFiles } from "./local-files.ts"
import type { ClosedWindow, WhyEnded } from "./program-pages.ts"
import { inBatches, type SceneFileAccess, type SceneInput, type ScenePaths } from "./scene-files.ts"
import type { PagePort } from "./video-engine.ts"

type Where = LinkValue<"scenes.where">
type Ended = Extract<LinkEvent, { kind: "scenes.ended" }>

export interface SceneWindow extends ClosedWindow {
  readonly process: number
  where(): Promise<Where>
}

export interface SceneHost {
  open(document: string, paths: ScenePaths, ended: (why: WhyEnded) => void, signal: AbortSignal): Promise<SceneWindow>
  room(): { readonly totalBytes: number, readonly freeBytes: number }
  /** Workbench's processes alone, by id. */
  held(): ReadonlyMap<number, number>
}

interface SceneWindowsDependencies {
  readonly host: SceneHost
  readonly files: Pick<LocalFiles, "open">
  readonly code: SceneFileAccess
  readonly tell: (page: object, event: Ended) => void
}

interface Opening {
  readonly page: object
  readonly stop: AbortController
  readonly requested: Set<string>
  window?: SceneWindow
  isSeen: boolean
}

interface Opened {
  readonly port: PagePort
  readonly missing: string[]
}

const WATCH_EVERY_MS = 2_000
const ALWAYS = 2
const OPEN_ABOVE = 1 / 8
const CLOSE_BELOW = 1 / 16

/** Windows belong to a page, including while its files are still being fetched. Pieces of a look keep their own rules. */
export class SceneWindows {
  readonly #deps: SceneWindowsDependencies
  readonly #asked = new Map<string, Opening>()
  readonly #known = new WeakMap<object, ReadonlySet<string>>()
  #watch: ReturnType<typeof setInterval> | undefined

  constructor(deps: SceneWindowsDependencies) {
    this.#deps = deps
  }

  knows(page: object, abilities: readonly string[]): void {
    this.#known.set(page, new Set(abilities))
  }

  knowsScenes(page: object): boolean {
    return this.#known.get(page)?.has("scenes") ?? false
  }

  async open({ id, document, files, projectId }: SceneInput, page: object): Promise<Opened | undefined> {
    const { host, code } = this.#deps
    if (this.#asked.has(id)) throw new Error("A window of this name is open already")
    const { freeBytes, totalBytes } = host.room()
    if (this.#asked.size >= ALWAYS && freeBytes <= totalBytes * OPEN_ABOVE) return undefined

    const opening: Opening = { page, stop: new AbortController(), requested: new Set(), isSeen: true }
    const { signal } = opening.stop
    this.#asked.set(id, opening)
    const paths = new Map<string, string | undefined>()
    const byName = new Map<string, Promise<string | undefined>>()
    try {
      await inBatches(Object.entries(files), async ([path, source]) => {
        signal.throwIfAborted()
        const key = "file" in source ? source.file : source.code
        const local = byName.get(key) ?? ("file" in source
          ? this.#deps.files.open(source.file).then(file => file?.path)
          : code.read(projectId, source.code, signal))
        byName.set(key, local)
        paths.set(path, await local)
      })
      signal.throwIfAborted()
      const window = await host.open(document, {
        has: name => paths.get(name) !== undefined,
        request: name => {
          // A named but missing file can turn up later. Unknown names can never enter this window's history.
          if (paths.has(name)) opening.requested.add(name)
          return paths.get(name)
        },
      }, why => {
        if (this.#asked.get(id) === opening) this.#ended(id, opening, why)
      }, signal)
      if (this.#asked.get(id) !== opening) {
        window.close()
        return undefined
      }
      opening.window = window
      this.#watch ??= setInterval(() => this.#look(), WATCH_EVERY_MS)
      return { port: window.port, missing: Object.keys(files).filter(path => paths.get(path) === undefined) }
    } catch (error) {
      if (signal.aborted) return undefined
      this.#forget(id)
      throw error
    }
  }

  where(id: string, page: object): Promise<Where> {
    const asked = this.#asked.get(id)
    return asked?.window && asked.page === page ? asked.window.where() : Promise.resolve(null)
  }

  /** All project names requested since this opening, across frames and reloads. Reading leaves them in place. */
  asked(id: string, page: object): LinkValue<"scenes.asked"> {
    const opening = this.#asked.get(id)
    return opening?.window && opening.page === page ? [...opening.requested] : []
  }

  seen(id: string, isSeen: boolean, page: object): void {
    const asked = this.#asked.get(id)
    if (!asked || asked.page !== page || isSeen === asked.isSeen) return
    asked.isSeen = isSeen
    // Iteration now visits the longest unused window first.
    this.#asked.delete(id)
    this.#asked.set(id, asked)
  }

  close(id: string, page: object): void {
    const asked = this.#asked.get(id)
    if (asked?.page === page) this.#forget(id)
  }

  left(page: object): void {
    this.#known.delete(page)
    for (const [id, asked] of this.#asked) if (asked.page === page) this.#forget(id)
  }

  dispose(): void {
    for (const id of this.#asked.keys()) this.#forget(id)
  }

  #forget(id: string): void {
    const asked = this.#asked.get(id)
    this.#asked.delete(id)
    asked?.stop.abort()
    asked?.window?.close()
    if (!this.#asked.size) {
      clearInterval(this.#watch)
      this.#watch = undefined
    }
  }

  #ended(id: string, { page, isSeen }: Opening, why: WhyEnded): void {
    const { freeBytes } = this.#deps.host.room()
    this.#forget(id)
    if (this.knowsScenes(page)) this.#deps.tell(page, { kind: "scenes.ended", id, why, freeBytes, wasSeen: isSeen })
  }

  /** Under pressure close one at a time, so the computer can recover before another one goes. */
  #look(): void {
    const { host } = this.#deps
    const { totalBytes, freeBytes } = host.room()
    if (freeBytes >= totalBytes * CLOSE_BELOW) return
    for (const [id, asked] of this.#asked) {
      if (!asked.isSeen) return this.#ended(id, asked, "TookTooMuch")
    }
    const held = host.held()
    const all = [...held.values()].reduce((sum, size) => sum + size, 0)
    for (const [id, asked] of this.#asked) {
      if (asked.window && (held.get(asked.window.process) ?? 0) > all / 2) return this.#ended(id, asked, "TookTooMuch")
    }
  }
}
