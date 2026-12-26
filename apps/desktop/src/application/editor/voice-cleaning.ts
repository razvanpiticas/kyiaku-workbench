import type { CleaningStrength, LinkEvent, VoiceState } from "@workbench/contracts"

import type { RecordingFile } from "./file-kinds.ts"

/** The cleaned voices on this computer, by the recording, its sound and the strength. */
export interface CleanedVoices {
  /** Names how a voice sounds: which one of its recording it is, and how it was cleaned. Known before it is there. */
  voiceName(track: number, strength: CleaningStrength): string
  /** The file of one, or nothing when it isn't there. */
  voice(recording: RecordingFile, track: number, strength: CleaningStrength): Promise<string | undefined>
  /** Makes one, with everything that is measured of it, and tells which share is done. */
  makeVoice(recording: RecordingFile, track: number, strength: CleaningStrength, onShare: (share: number) => void, signal: AbortSignal): Promise<void>
}

interface VoiceCleaningDependencies {
  readonly voices: CleanedVoices
  readonly tell: (event: Extract<LinkEvent, { kind: "voice" }>) => void
  /** Something is cleaned now, or nothing is any more. */
  readonly changed: () => void
  readonly failed: (error: unknown) => void
}

/** Which voice is asked for. */
export type Asked = readonly [recording: RecordingFile, track: number, strength: CleaningStrength]

/** One voice that is cleaned, or waits for its turn. */
interface Cleaning {
  readonly stop: AbortController
  /** Rejects when it couldn't be done, and when it was stopped. */
  readonly made: Promise<void>
  percent: number
  /** Whether a page wants it. */
  isWanted: boolean
}

const WHOLE = 100
/** Said until all of it is there. */
const NEARLY = 99
/** How long somebody who asks for a voice that is still cleaned is kept waiting. Then the page asks again. */
const WAIT_MS = 20_000

/**
 * Cleans voices one after the other. Nothing is remembered of one that Workbench's end broke off: the page asks for it again when
 * its project opens, and only what is whole is ever there.
 */
export class VoiceCleaning {
  readonly #deps: VoiceCleaningDependencies
  readonly #cleaning = new Map<string, Cleaning>()
  /** How many need a voice until they let go of it, whatever a page wants. */
  readonly #held = new Map<string, number>()
  #turn: Promise<void> = Promise.resolve()

  constructor(deps: VoiceCleaningDependencies) {
    this.#deps = deps
  }

  /** Whether a voice is cleaned, or waits for its turn. */
  get isCleaning(): boolean {
    return this.#cleaning.size > 0
  }

  /** Begins or goes on. One that is done stays as it is. */
  async clean(...asked: Asked): Promise<VoiceState> {
    if (!(await this.#stateOf(asked)).isDone) this.#begin(asked).isWanted = true
    return this.#stateOf(asked)
  }

  /** The page wants it no more. An export that needs it still gets it. */
  async stop(...asked: Asked): Promise<VoiceState> {
    const key = keyOf(asked)
    const cleaning = this.#cleaning.get(key)
    if (cleaning) cleaning.isWanted = false
    this.#dropUnwanted(key)
    return this.#stateOf(asked)
  }

  /** Begins it for an export, or lets it go on, until the returned function runs. Until then no page stops it. */
  hold(...asked: Asked): () => void {
    const letGo = this.#hold(asked)
    void this.#stateOf(asked).then(({ key, isDone }) => { if (!isDone && this.#held.has(key)) this.#begin(asked) }).catch(this.#deps.failed)
    return letGo
  }

  /** What a voice is known by among those of its recording, whether it is clean yet or not. */
  nameOf(track: number, strength: CleaningStrength): string {
    return this.#deps.voices.voiceName(track, strength)
  }

  /** Whether a voice is clean, so that nobody has to wait for it. */
  async isDone(...asked: Asked): Promise<boolean> {
    return (await this.#stateOf(asked)).isDone
  }

  /** The file of a voice, once it is clean. Begins when nobody else did, or when it failed before. Rejects when it can't be done. */
  async whenDone(...[recording, track, strength, signal]: readonly [...Asked, signal: AbortSignal]): Promise<string> {
    const { voices } = this.#deps
    const asked = [recording, track, strength] as const
    signal.throwIfAborted()
    if (!(await this.#stateOf(asked)).isDone) {
      const letGo = this.#hold(asked)
      try {
        await orAborted(this.#begin(asked).made, signal)
      } finally {
        letGo()
      }
    }
    const file = await voices.voice(...asked)
    if (file === undefined) throw new Error("A cleaned voice is gone")
    return file
  }

  /** The file for a page that reads it, `NotYet` when it wasn't clean in time, or nothing when nobody cleans it. */
  async read(...asked: Asked): Promise<string | "NotYet" | undefined> {
    const key = keyOf(asked)
    const cleaning = this.#cleaning.get(key)
    if (cleaning) {
      const { promise, resolve } = Promise.withResolvers<undefined>()
      const late = setTimeout(() => resolve(undefined), WAIT_MS)
      await Promise.race([promise, cleaning.made.catch(() => undefined)])
      clearTimeout(late)
      if (this.#cleaning.get(key) === cleaning) return "NotYet"
    }
    return this.#deps.voices.voice(...asked)
  }

  /** Resolves once nothing is cleaned any more. The pages hear that nothing more comes, and can ask again. */
  async stopAll(): Promise<void> {
    const stopped = [...this.#cleaning]
    this.#cleaning.clear()
    for (const [, { stop }] of stopped) stop.abort(new Error("The cleaning of voices was stopped"))
    await this.#turn
    for (const [key] of stopped) this.#tell({ key, percent: 0, isDone: false, isRunning: false })
  }

  async #stateOf(asked: Asked): Promise<VoiceState> {
    const key = keyOf(asked)
    // While it is made its file may be there already, without what is measured of it.
    const isDone = !this.#cleaning.has(key) && await this.#deps.voices.voice(...asked) !== undefined
    const running = isDone ? undefined : this.#cleaning.get(key)
    return { key, percent: isDone ? WHOLE : running?.percent ?? 0, isDone, isRunning: running !== undefined }
  }

  #begin(asked: Asked): Cleaning {
    const key = keyOf(asked)
    const known = this.#cleaning.get(key)
    if (known) return known
    const stop = new AbortController()
    const cleaning: Cleaning = { stop, made: this.#turn.then(() => this.#make(key, asked, stop.signal)), percent: 0, isWanted: false }
    this.#cleaning.set(key, cleaning)
    this.#turn = cleaning.made.catch(() => undefined)
    // A page may know it as stopped, or as failed.
    this.#tell({ key, percent: 0, isDone: false, isRunning: true })
    return cleaning
  }

  #hold(asked: Asked): () => void {
    const key = keyOf(asked)
    this.#held.set(key, (this.#held.get(key) ?? 0) + 1)
    return () => {
      const others = (this.#held.get(key) ?? 0) - 1
      if (others > 0) this.#held.set(key, others)
      else this.#held.delete(key)
      this.#dropUnwanted(key)
    }
  }

  async #make(key: string, asked: Asked, signal: AbortSignal): Promise<void> {
    const { voices, failed } = this.#deps
    const [recording, track, strength] = asked
    try {
      signal.throwIfAborted()
      await voices.makeVoice(recording, track, strength, share => this.#reached(key, share, signal), signal)
      signal.throwIfAborted()
      this.#cleaning.delete(key)
      this.#tell({ key, percent: WHOLE, isDone: true, isRunning: false })
    } catch (error) {
      // Whoever stopped it says so.
      if (!signal.aborted) {
        failed(error)
        this.#cleaning.delete(key)
        this.#tell({ key, percent: 0, isDone: false, isRunning: false })
      }
      throw error
    }
  }

  #reached(key: string, share: number, signal: AbortSignal): void {
    const cleaning = this.#cleaning.get(key)
    const percent = Math.min(NEARLY, Math.floor(share * WHOLE))
    if (!cleaning || signal.aborted || percent <= cleaning.percent) return
    cleaning.percent = percent
    this.#tell({ key, percent, isDone: false, isRunning: true })
  }

  #dropUnwanted(key: string): void {
    const cleaning = this.#cleaning.get(key)
    if (!cleaning || cleaning.isWanted || this.#held.has(key)) return
    this.#cleaning.delete(key)
    cleaning.stop.abort(new Error("Nobody wants this voice clean any more"))
    this.#tell({ key, percent: 0, isDone: false, isRunning: false })
  }

  #tell(state: VoiceState): void {
    this.#deps.tell({ kind: "voice", state })
    this.#deps.changed()
  }
}

function keyOf([{ facts: { fingerprint, soundTracks } }, track, strength]: Asked): string {
  if (!soundTracks.some(({ index }) => index === track)) throw new Error("This recording has no such sound")
  return `${fingerprint}:${track}:${strength}`
}

/** What is waited for goes on when only the waiting ends. */
async function orAborted(made: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const { promise, reject } = Promise.withResolvers<never>()
  const abort = () => reject(signal.reason as Error)
  signal.addEventListener("abort", abort, { once: true })
  try {
    await Promise.race([made, promise])
  } finally {
    signal.removeEventListener("abort", abort)
  }
}
