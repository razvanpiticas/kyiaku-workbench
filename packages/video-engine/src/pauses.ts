import type { HeardWord } from "./listen.ts"
import { LEVEL_MS, type Levels } from "./loudness.ts"

export interface Pause {
  readonly startMs: number
  readonly endMs: number
}

/** A pause that is longer is offered to be shortened. */
export const LONG_PAUSE_MS = 700

/**
 * Stretches of at least `minMs` in which nothing is louder than `quiet`. The steps on both sides of one are partly quiet
 * too, so it is as long as its whole steps and about one more.
 */
export function quietStretches(levels: Levels, quiet: number, minMs: number): Pause[] {
  const found: Pause[] = []
  let from = 0
  for (let at = 0; at <= levels.length; at += 1) {
    if (at < levels.length && (levels[at] ?? 0) <= quiet) continue
    if (at > from && (at - from + 1) * LEVEL_MS >= minMs) found.push({ startMs: from * LEVEL_MS, endMs: at * LEVEL_MS })
    from = at + 1
  }
  return found
}

/** The quiet places between the words that are long enough to be shortened. */
export function pausesOf(levels: Levels, quiet: number, words: readonly HeardWord[]): Pause[] {
  return quietStretches(levels, quiet, LONG_PAUSE_MS)
    .filter(({ startMs, endMs }) => !words.some((word) => word.startMs >= startMs && word.endMs <= endMs && word.endMs > word.startMs))
}
