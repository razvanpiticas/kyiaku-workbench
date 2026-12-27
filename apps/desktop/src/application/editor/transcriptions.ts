import { TRANSCRIPTION_KEY, type HeardPart, type LinkEvent, type Transcription } from "@workbench/contracts"

import type { RecordingFile } from "./file-kinds.ts"
import type { VideoEngine } from "./video-engine.ts"

/** One sound of a recording in one language. Its text is the transcription's name on both sides of the link. */
export interface Spoken {
  readonly fingerprint: string
  readonly track: number
  /** A language's code, or "auto" for the one that is heard. */
  readonly language: string
}

/** What was written down so far, kept on this computer. */
export interface HeardWords {
  read(spoken: Spoken): Promise<readonly HeardPart[]>
  write(spoken: Spoken, parts: readonly HeardPart[]): Promise<void>
}

/** The sound of a recording, taken out of its file for as long as it is needed. */
export interface Sounds {
  sound(recording: RecordingFile, track: number): Promise<{ readonly heard: string, readonly levels: string }>
  dropSound(recording: RecordingFile, track: number): Promise<void>
}

interface TranscriptionsDependencies {
  readonly engine: Pick<VideoEngine, "listen">
  readonly sounds: Sounds
  readonly words: HeardWords
  readonly tell: (event: Extract<LinkEvent, { kind: "words" }>) => void
  readonly failed: (error: unknown) => void
  /** Something is to be written down, and nothing was before. */
  readonly began: () => void
  /** Nothing more is to be written down for now. */
  readonly rested: () => void
}

const ANY_LANGUAGE = "auto"

/**
 * Writes down what is said in the recordings, one sound after the other, because each takes the whole processor. Every
 * part is kept as it comes. So one that was stopped, by Workbench's end or by anything else, goes on where it was.
 */
export class Transcriptions {
  readonly #deps: TranscriptionsDependencies
  readonly #writing = new Map<string, AbortController>()
  #turn: Promise<void> = Promise.resolve()

  constructor(deps: TranscriptionsDependencies) {
    this.#deps = deps
  }

  /** Whether something is written down, or waits for its turn. */
  get isWriting(): boolean {
    return this.#writing.size > 0
  }

  /** Begins or goes on. One that is done stays as it is. */
  async write(recording: RecordingFile, track: number, language: string): Promise<Transcription> {
    const spoken = spokenIn(recording, track, language)
    const key = keyOf(spoken)
    const state = await this.#stateOf(recording, spoken)
    if (state.writtenMs === state.lengthMs) return state
    // It may have been asked for a second time meanwhile.
    if (!this.#writing.has(key)) {
      const stop = new AbortController()
      const isFirst = !this.isWriting
      this.#writing.set(key, stop)
      if (isFirst) this.#deps.began()
      this.#turn = this.#turn.then(() => this.#write(recording, spoken, stop.signal)).finally(() => {
        if (this.#writing.get(key) === stop) this.#writing.delete(key)
        if (!this.isWriting) this.#deps.rested()
      })
    }
    return { ...state, isWriting: true }
  }

  /** How far it is, without beginning anything. */
  soFar(recording: RecordingFile, track: number, language: string): Promise<Transcription> {
    return this.#stateOf(recording, spokenIn(recording, track, language))
  }

  /** What is written stays. */
  async stop(recording: RecordingFile, track: number, language: string): Promise<Transcription> {
    const spoken = spokenIn(recording, track, language)
    const key = keyOf(spoken)
    this.#writing.get(key)?.abort()
    this.#writing.delete(key)
    return this.#stateOf(recording, spoken)
  }

  async read(key: string, afterPart: number): Promise<HeardPart[]> {
    return (await this.#deps.words.read(spokenOf(key))).filter(({ part }) => part > afterPart)
  }

  /** Resolves once nothing listens any more. The pages hear that nothing more comes, and can ask again. */
  async stopAll(): Promise<void> {
    const stopped = [...this.#writing]
    this.#writing.clear()
    for (const [, stop] of stopped) stop.abort()
    await this.#turn
    for (const [key] of stopped) this.#deps.tell({ kind: "words", key, writtenMs: await this.#writtenMs(spokenOf(key)), part: null })
  }

  async #stateOf(recording: RecordingFile, spoken: Spoken): Promise<Transcription> {
    const key = keyOf(spoken)
    return { key, writtenMs: await this.#writtenMs(spoken), lengthMs: recording.facts.lengthMs, isWriting: this.#writing.has(key) }
  }

  async #writtenMs(spoken: Spoken): Promise<number> {
    return (await this.#deps.words.read(spoken)).at(-1)?.toMs ?? 0
  }

  async #write(recording: RecordingFile, spoken: Spoken, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return
    const { engine, sounds, words, tell, failed } = this.#deps
    const key = keyOf(spoken)
    let writtenMs = 0
    let keeping: Promise<void> = Promise.resolve()
    try {
      let parts = await words.read(spoken)
      const last = parts.at(-1)
      writtenMs = last?.toMs ?? 0
      const files = await sounds.sound(recording, spoken.track)
      await engine.listen({ ...files, lengthMs: recording.facts.lengthMs, language: languageOf(spoken, parts), after: last?.part ?? -1 }, part => {
        parts = [...parts, part]
        const soFar = parts
        // A part is told once it is kept, so a page never knows more than there is after a restart.
        keeping = keeping.then(async () => {
          await words.write(spoken, soFar)
          writtenMs = part.toMs
          if (!signal.aborted) tell({ kind: "words", key, writtenMs, part })
        })
        // It is waited for at the end. Until then a fault is nobody's.
        keeping.catch(() => undefined)
      }, signal).finally(() => keeping)
      await sounds.dropSound(recording, spoken.track)
    } catch (error) {
      if (signal.aborted) return
      failed(error)
      // The page then knows that nothing more comes.
      tell({ kind: "words", key, writtenMs, part: null })
    }
  }
}

/** The language that was heard in the first words counts for all the others. */
function languageOf({ language }: Spoken, parts: readonly HeardPart[]): string {
  return language === ANY_LANGUAGE ? parts.find(({ words }) => words.length > 0)?.language ?? ANY_LANGUAGE : language
}

function spokenIn({ facts }: RecordingFile, track: number, language: string): Spoken {
  if (!facts.soundTracks.some(({ index }) => index === track)) throw new Error("This recording has no such sound")
  return spokenOf(keyOf({ fingerprint: facts.fingerprint, track, language }))
}

function keyOf({ fingerprint, track, language }: Spoken): string {
  return `${fingerprint}:${track}:${language}`
}

/** The page sends the key back, and it becomes the name of a file, so nothing else passes. */
function spokenOf(key: string): Spoken {
  const [, fingerprint, track, language] = TRANSCRIPTION_KEY.exec(key) ?? []
  if (fingerprint === undefined || track === undefined || language === undefined) throw new Error("This names no sound of a recording")
  return { fingerprint, track: Number(track), language }
}
