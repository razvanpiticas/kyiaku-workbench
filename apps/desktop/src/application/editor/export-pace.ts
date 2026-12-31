import type { Encoding } from "@workbench/contracts"

import type { ExportHabits } from "./export-folders.ts"

/** What an export is made of, each kind with a pace of its own. */
export type WorkKind = "Pictures" | "Sound" | "Writing"
/** How much there is of each: pictures by the points that are drawn, with more for each stretch, sound by its parts, and the file by its bytes. */
export type Work = Readonly<Record<WorkKind, number>>
/** How much of each a second makes. Several parts of a sound are made at once, so of them it is how many such rounds. */
export type Paces = Work

const POINTS_AT_1080 = 1920 * 1080
const FRAME_RATE = 30
/** What a computer does that hasn't made an export yet: 90 pictures in 1080p, a round of the sound in 3.7 s, and 200 MB. */
const FIRST_PACES: Paces = { Pictures: 90 * POINTS_AT_1080, Sound: 1 / 3.7, Writing: 200_000_000 }
/**
 * This share of their pace pictures keep beside the sound, because both need the processor. 0.55 to 0.8 was measured. It goes by the
 * film, so none says it of the next one, and the middle is never far off.
 */
export const BESIDE_SOUND = 0.65
/** The same where no video chip encodes them. The processor does that too then, so the sound holds them up more: 0.43 was measured while all parts of it are made at once, and 0.6 over all of it. */
export const BESIDE_SOUND_WITHOUT_CHIP = 0.5
/** Until the page draws and the programs run. */
export const BEGIN_SECONDS = 1.5
/** Until the whole file is compared with what it was made of. */
export const CHECK_SECONDS = 2
/** Every stretch takes as long as so many pictures more, wherever it lies: it begins with a whole picture, and goes to Workbench by itself. 2 to 5 were measured. Its place in a file was looked up before. */
export const BEGUN_PICTURES = 3
/** The last parts of a sound are a round too, and they take this much of one, however few they are. */
const LAST_ROUND = 0.5

interface ExportPaceParts {
  readonly habits: Pick<ExportHabits, "exportPaces" | "rememberExportPaces">
  /** How many parts of a sound the engine makes at once. */
  readonly soundPartsAtOnce: number
}

/** How long exports take on this computer, by what the ones before took. */
export class ExportPace {
  readonly #parts: ExportPaceParts
  readonly #encoding: Encoding
  readonly #first: Paces
  #paces: Paces = FIRST_PACES

  constructor(parts: ExportPaceParts, encoding: Encoding = "Mp4", points = POINTS_AT_1080) {
    this.#parts = parts
    this.#encoding = encoding
    this.#first = encoding === "Mp4" ? FIRST_PACES : { ...FIRST_PACES, Pictures: points * 1000 / 25 }
  }

  /** An estimate for another file never changes the pace of the running one. */
  forEncoding(encoding: Encoding, points: number): ExportPace {
    return new ExportPace(this.#parts, encoding, points)
  }

  /** Reads what is remembered. Comes before everything else. */
  async open(): Promise<void> {
    this.#remember(await this.#parts.habits.exportPaces(this.#encoding) ?? {})
  }

  /** @param measured What the export at hand does itself, as far as that is known. It counts more than what is remembered. */
  secondsOf(kind: WorkKind, amount: number, measured: Partial<Paces> = {}): number {
    return this.#stepsOf(kind, amount) / (measured[kind] ?? this.#paces[kind])
  }

  /** The same for pictures, while the sound is made for so many seconds more. @param share Of their pace, beside it. */
  secondsToDraw(points: number, soundSeconds: number, measured: Partial<Paces> = {}, share = BESIDE_SOUND): number {
    const { Pictures: pace } = { ...this.#paces, ...measured }
    const meanwhile = Math.min(points, soundSeconds * pace * share)
    return (meanwhile / share + points - meanwhile) / pace
  }

  /** How long a whole export takes. All of it goes on at the same time. */
  secondsFor({ Pictures, Sound, Writing }: Work): number {
    const sound = this.secondsOf("Sound", Sound)
    return BEGIN_SECONDS + Math.max(this.secondsToDraw(Pictures, sound), sound, this.secondsOf("Writing", Writing)) + CHECK_SECONDS
  }

  /** The pace at which so much was done in so many seconds. */
  paceOf(kind: WorkKind, amount: number, seconds: number): number {
    return this.#stepsOf(kind, amount) / seconds
  }

  /** Remembers what an export did. What it did too little of stays as it was. */
  async learn(measured: Partial<Paces>): Promise<void> {
    if (Object.keys(measured).length === 0) return
    const { habits } = this.#parts
    const paces = { ...await habits.exportPaces(this.#encoding), ...measured }
    this.#remember(paces)
    await habits.rememberExportPaces(paces, this.#encoding)
  }

  #remember(paces: Partial<Paces>): void {
    this.#paces = { ...this.#first, ...paces }
  }

  /** Of a sound it is rounds. The first part of one is there when the whole round nearly is. */
  #stepsOf(kind: WorkKind, amount: number): number {
    if (kind !== "Sound") return amount
    const { soundPartsAtOnce } = this.#parts
    const last = amount % soundPartsAtOnce
    return (amount - last) / soundPartsAtOnce + (last === 0 ? 0 : Math.max(LAST_ROUND, last / soundPartsAtOnce))
  }
}

/** Seconds of film that a second makes when all of it is drawn in 1080p. A page from before reckons with it. Null before the first export. */
export function filmSpeedOf(paces: Partial<Paces> | undefined): number | null {
  return paces?.Pictures === undefined ? null : paces.Pictures / (POINTS_AT_1080 * FRAME_RATE)
}
