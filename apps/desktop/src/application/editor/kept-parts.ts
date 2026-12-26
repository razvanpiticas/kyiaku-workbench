import type { Result } from "@workbench/contracts"

import type { WrittenPart } from "./video-engine.ts"
import { NEEDED } from "./video-tools.ts"

/** Pictures of one stretch, or a part of the sound. */
export type PartEnding = "h264" | "aac"

/** A part where it lies. */
export interface PlacedPart extends WrittenPart {
  readonly file: string
}

/** A part that is here. */
export interface KeptPart extends PlacedPart {
  readonly key: string
  /** What else whoever made it wants to know of it. */
  readonly about: string
}

/** A part that was written where `unfinished` said, for a project that uses it. */
interface NewPart extends WrittenPart, Pick<KeptPart, "key" | "about"> {
  readonly ending: PartEnding
  readonly project: string
}

/** The kept parts on the disk, and the list of them. */
export interface PartStore {
  /** Makes it ready. Everything goes that another maker made, that a damaged list named, or that no list names. */
  open(maker: string): Promise<void>
  /** How many bytes all of them take. */
  readonly bytes: number
  find(key: string): KeptPart | undefined
  /** Where a part is written until it is whole. */
  unfinished(key: string, ending: PartEnding): Promise<string>
  /** Gives a whole part its name, and remembers it. */
  add(part: Omit<NewPart, "project">, usedAtMs: number): Promise<KeptPart>
  /** A project uses these parts now. Those that aren't here are left out. */
  use(project: string, keys: readonly string[], usedAtMs: number): void
  /** The longest unused first. */
  byUse(): readonly Pick<KeptPart, "key" | "bytes">[]
  remove(keys: readonly string[]): Promise<void>
  /** What the one project uses, the other uses too. */
  share(project: string, copy: string): void
  /** The project uses nothing any more. Answers the parts that nobody uses now. */
  leave(project: string): readonly string[]
  /** Remembers what an export was made of. */
  madeOf(exportId: string, project: string, keys: readonly string[]): void
  /** Whether all that an export was made of is still here. */
  isWhole(exportId: string): boolean
  /** Forgets what every other export was made of. */
  keepExports(exportIds: readonly string[]): void
  clear(): Promise<void>
  close(): void
}

interface KeptPartsDependencies {
  readonly store: PartStore
  /** Names everything that decides how a part comes out, apart from what it shows. */
  readonly maker: () => Promise<string>
  /** An export runs or waits, and may need them. */
  readonly isNeeded: () => boolean
  readonly now: () => number
  readonly limitBytes?: number
}

const LIMIT_BYTES = 20_000_000_000

/**
 * The parts that finished videos were made of. The next export of the same project, or of a copy, makes only what isn't here.
 * They are only time saved, so everything goes in doubt, and the longest unused go when all take more than 20 GB.
 */
export class KeptParts {
  readonly #deps: KeptPartsDependencies
  readonly #limitBytes: number
  /** How many need a part until they let go of it. */
  readonly #held = new Map<string, number>()
  #maker: string | undefined
  /** Changes of the store come one after the other. */
  #turn: Promise<unknown> = Promise.resolve()

  constructor(deps: KeptPartsDependencies) {
    this.#deps = deps
    this.#limitBytes = deps.limitBytes ?? LIMIT_BYTES
  }

  /** Comes before everything else, and before every export: other video tools make other parts. While one runs or waits, all stays as that found it. */
  open(): Promise<void> {
    return this.#inTurn(() => this.#open())
  }

  /** How many bytes they take. */
  get size(): number {
    return this.#maker === undefined ? 0 : this.#deps.store.bytes
  }

  find(key: string): KeptPart | undefined {
    return this.#deps.store.find(key)
  }

  /** Those that aren't here. */
  missing(keys: readonly string[]): string[] {
    return keys.filter(key => !this.find(key))
  }

  unfinished(key: string, ending: PartEnding): Promise<string> {
    return this.#deps.store.unfinished(key, ending)
  }

  /** Nothing when there is no room for it: then its file still lies where `unfinished` said. */
  keep({ project, ...part }: NewPart): Promise<KeptPart | undefined> {
    const { store, now } = this.#deps
    return this.#inTurn(async () => {
      const missing = store.bytes + part.bytes - (store.find(part.key)?.bytes ?? 0) - this.#limitBytes
      const { keys, bytes } = this.#longestUnused(missing, [])
      if (bytes < missing) return undefined
      await store.remove(keys)
      const kept = await store.add(part, now())
      store.use(project, [part.key], now())
      return kept
    })
  }

  /** Nobody may remove these until the returned function runs, whether they are here yet or not. */
  hold(keys: readonly string[]): () => void {
    for (const key of keys) this.#held.set(key, (this.#held.get(key) ?? 0) + 1)
    return () => {
      for (const key of keys) {
        const others = (this.#held.get(key) ?? 0) - 1
        if (others > 0) this.#held.set(key, others)
        else this.#held.delete(key)
      }
    }
  }

  /** An export of the project needs these. */
  use(project: string, keys: readonly string[]): void {
    this.#deps.store.use(project, keys, this.#deps.now())
  }

  /** They are damaged or gone, whoever holds them. */
  forget(keys: readonly string[]): Promise<void> {
    return this.#inTurn(() => this.#deps.store.remove(keys))
  }

  /** @param exportIds Every export that somebody may still ask about. What the others were made of is forgotten. */
  madeOf(exportId: string, project: string, keys: readonly string[], exportIds: readonly string[]): void {
    const { store } = this.#deps
    store.madeOf(exportId, project, keys)
    store.keepExports(exportIds)
  }

  /** Whether everything is still here that an export was made of. */
  isWhole(exportId: string): boolean {
    return this.#deps.store.isWhole(exportId)
  }

  copied(project: string, copy: string): Promise<void> {
    return this.#inTurn(async () => {
      await this.#open()
      this.#deps.store.share(project, copy)
    })
  }

  /** What no other project uses goes. What an export needs now goes later, as the longest unused. */
  deleted(project: string): Promise<void> {
    const { store } = this.#deps
    return this.#inTurn(async () => {
      await this.#open()
      await store.remove(store.leave(project).filter(key => !this.#held.has(key)))
    })
  }

  /** How many bytes could go for something else. */
  canGiveWay(except: readonly string[]): number {
    return this.#longestUnused(Infinity, except).bytes
  }

  /** Removes the longest unused until so many bytes are free, and answers how many that are. */
  giveWay(bytes: number, except: readonly string[]): Promise<number> {
    return this.#inTurn(async () => {
      const going = this.#longestUnused(bytes, except)
      await this.#deps.store.remove(going.keys)
      return going.bytes
    })
  }

  async clear(): Promise<Result<undefined>> {
    if (this.#deps.isNeeded()) return { ok: false, error: NEEDED }
    await this.#inTurn(async () => {
      await this.#open()
      await this.#deps.store.clear()
    })
    return { ok: true, value: undefined }
  }

  async dispose(): Promise<void> {
    await this.#turn
    if (this.#maker !== undefined) this.#deps.store.close()
    this.#maker = undefined
  }

  async #open(): Promise<void> {
    const { store, maker, isNeeded } = this.#deps
    if (this.#maker !== undefined && isNeeded()) return
    const now = await maker()
    if (now === this.#maker) return
    this.#maker = undefined
    await store.open(now)
    this.#maker = now
  }

  /** As many as take so many bytes, or all that may go. */
  #longestUnused(bytes: number, except: readonly string[]): { readonly keys: readonly string[], readonly bytes: number } {
    const staying = new Set(except)
    const keys: string[] = []
    let sum = 0
    for (const part of bytes > 0 ? this.#deps.store.byUse() : []) {
      if (sum >= bytes) break
      if (staying.has(part.key) || this.#held.has(part.key)) continue
      keys.push(part.key)
      sum += part.bytes
    }
    return { keys, bytes: sum }
  }

  #inTurn<Value>(work: () => Promise<Value>): Promise<Value> {
    const done = this.#turn.then(work)
    this.#turn = done.catch(() => undefined)
    return done
  }
}

/** Keeps a part, or moves it to where it goes with its export when there is no room for it. */
export async function placeOf(part: NewPart, kept: Pick<KeptParts, "unfinished" | "keep">, elsewhere: string, move: (from: string, to: string) => Promise<void>): Promise<PlacedPart> {
  const here = await kept.keep(part)
  if (here) return here
  await move(await kept.unfinished(part.key, part.ending), elsewhere)
  return { bytes: part.bytes, sha256: part.sha256, file: elsewhere }
}
