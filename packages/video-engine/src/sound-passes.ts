/** A stretch of a recording that is heard without a break, with every sound of it that the founder wants to hear. Times are whole milliseconds. */
export interface HeardStretch {
  readonly path: string
  /** The numbers of its sounds in the file. */
  readonly tracks: readonly number[]
  readonly startMs: number
  readonly endMs: number
  /** When it begins in the film. */
  readonly atMs: number
}

/** One reading of a recording from its beginning towards its end, which gives several stretches. */
export interface SoundPass {
  readonly path: string
  readonly tracks: readonly number[]
  readonly stretches: readonly HeardStretch[]
}

/** What the page orders: one entry for each sound of a stretch. */
interface OrderedSound extends Omit<HeardStretch, "tracks"> {
  readonly track: number
}

/** Every join fades out and in, in the preview as in the file, so none is heard as a click. */
const FADE_MS = 10

/** Puts the sounds of one stretch together, and the stretches in the film's order. */
export function heardStretches(sounds: readonly OrderedSound[]): HeardStretch[] {
  const stretches = Map.groupBy(sounds, ({ path, startMs, endMs, atMs }) => JSON.stringify([atMs, path, startMs, endMs]))
  return [...stretches.values()].flatMap(([first, ...others]) => {
    if (!first) return []
    const { track, ...stretch } = first
    return [{ ...stretch, tracks: [track, ...others.map(other => other.track)].toSorted((one, other) => one - other) }]
  }).toSorted((one, other) => one.atMs - other.atMs)
}

/** A new pass begins only where the film goes back in time, or on to another recording. */
export function soundPasses(stretches: readonly HeardStretch[]): SoundPass[] {
  const passes: { path: string, tracks: readonly number[], stretches: HeardStretch[] }[] = []
  for (const stretch of stretches) {
    const pass = passes.at(-1)
    const last = pass?.stretches.at(-1)
    if (pass && last && pass.path === stretch.path && String(pass.tracks) === String(stretch.tracks) && last.endMs <= stretch.startMs) pass.stretches.push(stretch)
    else passes.push({ path: stretch.path, tracks: stretch.tracks, stretches: [stretch] })
  }
  return passes
}

/** How much of a stretch is heard at a moment of it, from 0 to 1. */
export function fadeAt(msIntoStretch: number, lengthMs: number): number {
  return Math.max(0, Math.min(1, msIntoStretch / FADE_MS, (lengthMs - msIntoStretch) / FADE_MS))
}
