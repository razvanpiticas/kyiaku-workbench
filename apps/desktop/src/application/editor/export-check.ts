import type { PlannedStretch } from "./export-plan.ts"
import type { PlacedPart } from "./kept-parts.ts"
import type { CheckedPlace } from "./video-engine.ts"

/** More would take longer than a small change. */
const MOST_PLACES = 8
/** Its beginning, its middle and its end. */
const LEAST_PLACES = 3

/** What a film was made of. */
export interface MadeFilm {
  readonly plan: readonly PlannedStretch[]
  /** Where a drawn or kept stretch lies. Nothing for one that was copied. */
  readonly stretch: (index: number) => Pick<PlacedPart, "file"> | undefined
  /** The part of the sound that is heard with a picture, by the picture's number. */
  readonly sound: (picture: number) => (CheckedPlace["sound"] & { readonly index: number }) | undefined
}

/** Pictures of the film that lie side by side where they come from. */
interface Run {
  /** The number of its first picture in the film. */
  readonly picture: number
  readonly stretches: PlannedStretch[]
  count: number
}

/** What may be the fault of a file that came out wrong. */
export interface Suspects {
  /** Recordings that were copied from, by their fingerprints. */
  readonly recordings: readonly string[]
  /** The other stretches and the parts of the sound, by their numbers. */
  readonly stretches: readonly number[]
  readonly sounds: readonly number[]
}

/** Where a finished film is compared with what it was made of: where two runs meet, because everything else is copied as it is. */
export class ExportCheck {
  readonly #film: MadeFilm
  readonly #runs: readonly Run[]
  readonly #checked: readonly Run[]

  /** @param isProven Whether a recording's copied pictures were right before. The first and the last join of every other one are looked at too. */
  constructor(film: MadeFilm, isProven: (fingerprint: string) => boolean) {
    this.#film = film
    this.#runs = runsOf(film)
    // In a film without joins its stretches do as well.
    const candidates = this.#runs.length < LEAST_PLACES ? eachAlone(this.#runs) : this.#runs
    const frames = this.#runs.reduce((sum, { count }) => sum + count, 0)
    const nearest = (picture: number) => candidates.reduce((best, run) => Math.abs(run.picture - picture) < Math.abs(best.picture - picture) ? run : best)
    const unproven = [...Map.groupBy(candidates, run => this.#recordingOf(run))].flatMap(([recording, runs]) => recording === undefined || isProven(recording) ? [] : [runs.at(0), runs.at(-1)])
    this.#checked = [...new Set([nearest(0), nearest(frames / 2), nearest(frames), ...unproven.flatMap(run => run ?? [])])].slice(0, MOST_PLACES)
  }

  /** What the engine compares. */
  get places(): CheckedPlace[] {
    return this.#checked.map(({ picture, count, stretches }) => {
      const [first] = stretches
      if (!first) throw new Error("A run of a film has no stretch")
      const heard = this.#film.sound(picture)
      const sound = heard ? { sound: { file: heard.file, startsMs: heard.startsMs } } : {}
      const drawn = this.#film.stretch(first.index)
      if (drawn) return { picture, count, from: { kind: "Stretch", file: drawn.file }, ...sound }
      if (!first.copied) throw new Error(`Stretch ${first.index} of a film was never there`)
      const { source: { path, index }, fromPicture } = first.copied
      return { picture, count, from: { kind: "Recording", path, index, fromPicture }, ...sound }
    })
  }

  /** The recordings that nothing is wrong with, when nothing is wrong at all these places. */
  get proven(): readonly string[] {
    const last = new Map(this.#runs.map(run => [this.#recordingOf(run), run.picture]))
    return this.#checked.flatMap(run => {
      const recording = this.#recordingOf(run)
      return recording !== undefined && last.get(recording) === run.picture ? [recording] : []
    })
  }

  /**
   * What is not to be used again after a file came out wrong.
   *
   * @param places Which of the places are wrong. With none, something is wrong with all of the file: that is laid on whatever was copied, and only without that on everything.
   */
  suspects(places: readonly number[]): Suspects {
    const isCopied = (run: Run) => this.#recordingOf(run) !== undefined
    const wrong = this.#checked.filter((_, place) => places.includes(place))
    // A picture may look wrong for what stands before it.
    const there = this.#runs.filter(({ picture, count }) => wrong.some(run => run.picture >= picture && run.picture <= picture + count))
    const all = this.#runs.some(isCopied) ? this.#runs.filter(isCopied) : this.#runs
    const runs = places.length > 0 ? there : all
    const heard = places.length > 0 ? wrong : runs.filter(run => !isCopied(run))
    return {
      recordings: [...new Set(runs.flatMap(run => this.#recordingOf(run) ?? []))],
      stretches: runs.filter(run => !isCopied(run)).flatMap(({ stretches }) => stretches.map(({ index }) => index)),
      sounds: [...new Set(heard.flatMap(({ picture }) => this.#film.sound(picture)?.index ?? []))],
    }
  }

  #recordingOf({ stretches: [first] }: Run): string | undefined {
    return first && !this.#film.stretch(first.index) ? first.copied?.source.fingerprint : undefined
  }
}

function runsOf({ plan, stretch }: MadeFilm): Run[] {
  const runs: Run[] = []
  let picture = 0
  for (const planned of plan) {
    const before = runs.at(-1)
    const last = before?.stretches.at(-1)
    const goesOn = last?.copied && planned.copied && !stretch(last.index) && !stretch(planned.index)
      && last.copied.source === planned.copied.source && last.copied.fromPicture + last.uses === planned.copied.fromPicture
    if (before && goesOn) {
      before.stretches.push(planned)
      before.count += planned.uses
    } else runs.push({ picture, stretches: [planned], count: planned.uses })
    picture += planned.uses
  }
  return runs
}

function eachAlone(runs: readonly Run[]): Run[] {
  return runs.flatMap(({ picture, stretches }) => {
    let at = picture
    return stretches.map(stretch => {
      const run = { picture: at, stretches: [stretch], count: stretch.uses }
      at += stretch.uses
      return run
    })
  })
}
