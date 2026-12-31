import type { Answer, CleaningStrength, LinkInput, LinkValue } from "@workbench/contracts"

import type { HeardFile } from "./file-kinds.ts"
import type { LocalFiles } from "./local-files.ts"
import type { SoundPlace, VideoEngine } from "./video-engine.ts"
import type { VoiceCleaning } from "./voice-cleaning.ts"

type Kind = "made" | "bands" | "beats"

export interface SoundStorage {
  soundFile(key: string, kind: Kind): Promise<{ path: string, exists: boolean }>
}

interface Dependencies {
  readonly files: Pick<LocalFiles, "open">
  readonly engine: Pick<VideoEngine, "bands" | "beats" | "makeSound">
  readonly voices: Pick<VoiceCleaning, "whenDone" | "nameOf">
  readonly store: SoundStorage
  readonly failed: (error: unknown) => void
}

interface Progress {
  readonly stopped: AbortController
  readonly result: Promise<string>
  share: number
  path?: string
  failed?: boolean
}

interface Source {
  readonly file: HeardFile
  readonly track: number
  readonly cleaned: CleaningStrength | undefined
}

interface Made {
  readonly fingerprint: string
  readonly track: number
  readonly lengthMs: number
  readonly job: Progress
}

const missing = { ok: false, problem: { code: "NotHere" } } as const
// The speed map now keeps short sounds even between two widely spaced reads.
const RULE = 2

const keyOf = async (value: object): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
}

const address = (id: string, track: number, strength?: CleaningStrength) => id + "/" + track + "/" + (strength ?? "")

/** Workbench keeps only derived sound files. The same bytes and instructions always use the same job. */
export class MadeSounds {
  readonly #deps: Dependencies
  readonly #jobs = new Map<string, Progress>()
  readonly #made = new Map<string, Made>()
  readonly #bands = new Map<string, Progress>()
  readonly #beats = new Map<string, Progress>()

  constructor(deps: Dependencies) {
    this.#deps = deps
  }

  async make({ id, track, as, cleaned }: LinkInput<"sounds.make">): Promise<Answer<LinkValue<"sounds.make">>> {
    const source = await this.#source(id, track, cleaned)
    if (!source) return missing
    const key = await keyOf([this.#name(source), as])
    const job = this.#start(key, "made", async (file, share, signal) => {
      const place = await this.#open(source, signal)
      await this.#deps.engine.makeSound({ ...place, as, file }, share, signal)
    })
    if (job.failed) return missing
    this.#made.set(key, { fingerprint: source.file.facts.fingerprint, track, lengthMs: as.lengthMs, job })
    return { ok: true, value: { key, share: job.share } }
  }

  async measure({ id, what, track = 0, made, cleaned }: LinkInput<"sounds.measure">): Promise<Answer<LinkValue<"sounds.measure">>> {
    const source = await this.#source(id, track, cleaned)
    if (!source) return missing
    const changed = made && this.#made.get(made)
    if (made && (!changed || changed.fingerprint !== source.file.facts.fingerprint || changed.track !== track)) return missing
    const key = made ?? await keyOf(this.#name(source))
    const lengthMs = changed ? changed.lengthMs : source.file.facts.lengthMs
    const bands = this.#start(key, "bands", async (file, share, signal) => {
      const place: SoundPlace = changed ? { path: await changed.job.result, track: 0, kind: "Sound" } : await this.#open(source, signal)
      await this.#deps.engine.bands({ ...place, file, lengthMs }, share, signal)
    })
    if (bands.failed) return missing
    this.#bands.set(made ? address(made, 0) : address(id, track, cleaned), bands)
    if (what === "Bands") return { ok: true, value: { share: bands.share } }
    const beats = this.#start(key, "beats", async (file, _share, signal) => {
      await this.#deps.engine.beats({ bands: await bands.result, file }, signal)
    })
    if (beats.failed) return missing
    this.#beats.set(made ?? id, beats)
    return { ok: true, value: { share: beats.share || bands.share * 0.9 } }
  }

  /** Only keys asked for by a local page can be opened, and only for their own sound. */
  async whenDone(key: string, source: HeardFile, track: number, signal: AbortSignal): Promise<string> {
    const made = this.#made.get(key)
    if (!made || made.fingerprint !== source.facts.fingerprint || made.track !== track) throw new Error("The changed sound isn't here.")
    signal.throwIfAborted()
    const cancelled = Promise.withResolvers<never>()
    const stop = () => cancelled.reject(new Error("The export was stopped."))
    signal.addEventListener("abort", stop, { once: true })
    try {
      return await Promise.race([made.job.result, cancelled.promise])
    } finally {
      signal.removeEventListener("abort", stop)
    }
  }

  read(kind: Kind, id: string, track: number, cleaned?: CleaningStrength): string | undefined {
    if (kind === "made") return this.#made.get(id)?.job.path
    return (kind === "beats" ? this.#beats.get(id) : this.#bands.get(address(id, track, cleaned)))?.path
  }

  async stopAll(): Promise<void> {
    const jobs = [...this.#jobs.values()]
    for (const job of jobs) job.stopped.abort()
    await Promise.allSettled(jobs.map(job => job.result))
    this.#jobs.clear()
    this.#made.clear()
    this.#bands.clear()
    this.#beats.clear()
  }

  async #source(id: string, track: number, cleaned: CleaningStrength | undefined): Promise<Source | undefined> {
    const file = await this.#deps.files.open(id)
    if (!file || file.kind !== "Recording" && file.kind !== "Sound" || cleaned && file.kind !== "Recording") return
    if (!file.facts.soundTracks.some(sound => sound.index === track)) return
    return { file, track, cleaned }
  }

  #name({ file, track, cleaned }: Source) {
    return [RULE, file.facts.fingerprint, track, cleaned && this.#deps.voices.nameOf(track, cleaned)]
  }

  async #open({ file, track, cleaned }: Source, signal: AbortSignal): Promise<SoundPlace> {
    if (!cleaned || file.kind !== "Recording") return { kind: file.kind, path: file.path, track }
    return { path: await this.#deps.voices.whenDone(file, track, cleaned, signal), kind: "Recording", track: 0 }
  }

  #start(key: string, kind: Kind, write: (path: string, share: (value: number) => void, signal: AbortSignal) => Promise<void>): Progress {
    const name = kind + "/" + key
    const before = this.#jobs.get(name)
    if (before) {
      // The next poll sees the failure. A later request can try again.
      if (before.failed) this.#jobs.delete(name)
      return before
    }
    const stopped = new AbortController()
    const result = this.#deps.store.soundFile(key, kind).then(async ({ path, exists }) => {
      if (!exists) await write(path, share => { job.share = Math.min(0.999, share) }, stopped.signal)
      job.share = 1
      job.path = path
      return path
    })
    const job: Progress = { result, stopped, share: 0 }
    result.catch((error: unknown) => {
      job.failed = true
      if (!stopped.signal.aborted) this.#deps.failed(error)
    })
    this.#jobs.set(name, job)
    return job
  }
}
