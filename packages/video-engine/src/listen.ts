/** Sound that a listener hears at once, from one quiet place to the next. */
export interface SoundPart {
  readonly part: number
  readonly fromMs: number
  readonly toMs: number
  readonly isLast: boolean
  /** One channel at `HEARD_RATE`. */
  readonly samples: Int16Array
}

export interface HeardWord {
  readonly text: string
  /** Times stand on the recording. */
  readonly startMs: number
  /** The sound begins here. A cut can start earlier in the silence. */
  readonly saidMs?: number | undefined
  readonly endMs: number
  /** Counted from 0 in every part. */
  readonly sentence: number
}

/** A word as the program heard it. Its edges are only about right, and it may begin before the word before it has ended. */
export interface RoughWord extends HeardWord {
  /** When its last letter was said. A mark such as a comma lasts from here to `endMs`, and may hold the beginning of the next word. */
  readonly lastLetterMs: number
}

export interface HeardSpeech {
  /** The code that was asked for, or the one that was heard for "auto". */
  readonly language: string
  readonly words: readonly RoughWord[]
}

/** Writes down what is said. */
export interface Listener {
  hear(sound: SoundPart, language: string, signal: AbortSignal): Promise<HeardSpeech>
}

export const HEARD_RATE = 16_000
