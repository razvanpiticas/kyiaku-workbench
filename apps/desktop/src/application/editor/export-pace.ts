import type { ExportHabits } from "./export-folders.ts"

/** What an export is made of, each kind with a pace of its own. */
export type WorkKind = "Pictures" | "Sound" | "Writing"
/** How much there is of each: pictures by the points that are drawn, with more for each place that is looked up in a file, sound by its parts, and the file by its bytes. */
export type Work = Readonly<Record<WorkKind, number>>
/**
 * How much of each a second makes. Several parts of a sound are made at once, so of them it is how many such rounds. Meanwhile
 * pictures are drawn at only a share of their pace, because both need the processor.
 */
export type Paces = Readonly<Record<WorkKind | "BesideSound", number>>

const POINTS_AT_1080 = 1920 * 1080
const FRAME_RATE = 30
/** What a computer does that hasn't made an export yet: 90 pictures in 1080p, or 58 beside the sound, a round of that in 3.7 s, and 200 MB. */
const FIRST_PACES: Paces = { Pictures: 90 * POINTS_AT_1080, BesideSound: 0.65, Sound: 1 / 3.7, Writing: 200_000_000 }
/** Until the page draws and the programs run. */
export const BEGIN_SECONDS = 1.5
/** Until the whole file is compared with what it was made of. */
export const CHECK_SECONDS = 2
/** Finding the first picture of a stretch in a file takes as long as drawing so many: 0.1 s at the pace above. */
export const LOOKED_UP_PICTURES = 9

interface ExportPaceParts {
  readonly habits: Pick<ExportHabits, "exportPaces" | "rememberExportPaces">
  /** How many parts of a sound the engine makes at once. */
  readonly soundPartsAtOnce: number
}

/** How long exports take on this computer, by what the ones before took. */
export class ExportPace {
  readonly #parts: ExportPaceParts
  #paces: Paces = FIRST_PACES
  #remembered: Partial<Paces> = {}

  constructor(parts: ExportPaceParts) {
    this.#parts = parts
  }

  /** Reads what is remembered. Comes before everything else. */
  async open(): Promise<void> {
    this.#remember(await this.#parts.habits.exportPaces() ?? {})
  }

  /** @param measured What the export at hand does itself, as far as that is known. It counts more than what is remembered. */
  secondsOf(kind: WorkKind, amount: number, measured: Partial<Paces> = {}): number {
    return this.#stepsOf(kind, amount) / (measured[kind] ?? this.#paces[kind])
  }

  /** The same for pictures, while the sound is made for so many seconds more. */
  secondsToDraw(points: number, soundSeconds: number, measured: Partial<Paces> = {}): number {
    const { Pictures: pace, BesideSound: share } = { ...this.#paces, ...measured }
    const meanwhile = Math.min(points, soundSeconds * pace * share)
    return (meanwhile / share + points - meanwhile) / pace
  }

  /** How long a whole export takes. All of it goes on at the same time. */
  secondsFor({ Pictures, Sound, Writing }: Work): number {
    const sound = this.secondsOf("Sound", Sound)
    return BEGIN_SECONDS + Math.max(this.secondsToDraw(Pictures, sound), sound, this.secondsOf("Writing", Writing)) + CHECK_SECONDS
  }

  /** The share of its pace at which drawing goes on beside the sound, as far as that is remembered. */
  get besideSound(): number {
    return this.#paces.BesideSound
  }

  /** How fast exports drew before on this computer. Nothing before the first one. */
  get drawnBefore(): number | undefined {
    return this.#remembered.Pictures
  }

  /** The pace at which so much was done in so many seconds. */
  paceOf(kind: WorkKind, amount: number, seconds: number): number {
    return this.#stepsOf(kind, amount) / seconds
  }

  /** Remembers what an export did. What it did too little of stays as it was. */
  async learn(measured: Partial<Paces>): Promise<void> {
    if (Object.keys(measured).length === 0) return
    const { habits } = this.#parts
    const { BesideSound } = measured
    // Every film is held up a little differently, so one alone doesn't decide what the next is reckoned with.
    const paces = { ...await habits.exportPaces(), ...measured, ...BesideSound !== undefined && { BesideSound: (BesideSound + this.#paces.BesideSound) / 2 } }
    this.#remember(paces)
    await habits.rememberExportPaces(paces)
  }

  #remember(paces: Partial<Paces>): void {
    this.#remembered = paces
    this.#paces = { ...FIRST_PACES, ...paces }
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
