import type { ExportHabits } from "./export-folders.ts"

/** What an export is made of, each kind with a pace of its own. */
export type WorkKind = "Pictures" | "Sound" | "Writing"
/** How much there is of each: pictures by the points that are drawn, sound by its parts, and the file by its bytes. */
export type Work = Readonly<Record<WorkKind, number>>
/** How much of each a second makes. Several parts of a sound are made at once, so of them it is how many such rounds. */
export type Paces = Readonly<Record<WorkKind, number>>

const POINTS_AT_1080 = 1920 * 1080
const FRAME_RATE = 30
/** What a computer does that hasn't made an export yet: 90 pictures in 1080p, a round of the sound in 3.7 s, and 200 MB. */
const FIRST_PACES: Paces = { Pictures: 90 * POINTS_AT_1080, Sound: 1 / 3.7, Writing: 200_000_000 }
/** Until the page draws and the programs run. */
export const BEGIN_SECONDS = 1.5

interface ExportPaceParts {
  readonly habits: Pick<ExportHabits, "exportPaces" | "rememberExportPaces">
  /** How many parts of a sound the engine makes at once. */
  readonly soundPartsAtOnce: number
}

/** How long exports take on this computer, by what the ones before took. */
export class ExportPace {
  readonly #parts: ExportPaceParts
  #paces: Paces = FIRST_PACES

  constructor(parts: ExportPaceParts) {
    this.#parts = parts
  }

  /** Reads what is remembered. Comes before everything else. */
  async open(): Promise<void> {
    this.#paces = { ...FIRST_PACES, ...await this.#parts.habits.exportPaces() }
  }

  /** @param measured What the export at hand does itself, as far as that is known. It counts more than what is remembered. */
  secondsOf(kind: WorkKind, amount: number, measured: Partial<Paces> = {}): number {
    return this.#stepsOf(kind, amount) / (measured[kind] ?? this.#paces[kind])
  }

  /** How long a whole export takes. The file waits for all of the sound, whose loudness is known only then, and the pictures are drawn meanwhile. */
  secondsFor({ Pictures, Sound, Writing }: Work): number {
    return BEGIN_SECONDS + Math.max(this.secondsOf("Pictures", Pictures), this.secondsOf("Sound", Sound) + this.secondsOf("Writing", Writing))
  }

  /** The pace at which so much was done in so many seconds. */
  paceOf(kind: WorkKind, amount: number, seconds: number): number {
    return this.#stepsOf(kind, amount) / seconds
  }

  /** Remembers what an export did. What it did too little of stays as it was. */
  async learn(measured: Partial<Paces>): Promise<void> {
    if (Object.keys(measured).length === 0) return
    const { habits } = this.#parts
    const paces = { ...await habits.exportPaces(), ...measured }
    this.#paces = { ...FIRST_PACES, ...paces }
    await habits.rememberExportPaces(paces)
  }

  /** The first part of a round is there when the whole round nearly is. */
  #stepsOf(kind: WorkKind, amount: number): number {
    return kind === "Sound" ? Math.ceil(amount / this.#parts.soundPartsAtOnce) : amount
  }
}

/** Seconds of film that a second makes when all of it is drawn in 1080p. A page from before reckons with it. Null before the first export. */
export function filmSpeedOf(paces: Partial<Paces> | undefined): number | null {
  return paces?.Pictures === undefined ? null : paces.Pictures / (POINTS_AT_1080 * FRAME_RATE)
}
