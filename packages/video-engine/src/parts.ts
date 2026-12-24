import type { Pause } from "./pauses.ts"

/** The first part is short, so the first words stand there soon. */
const FIRST_PART_MS = 60_000
const PART_MS = 300_000
/** A part ends at the longest quiet place in this last stretch of it. */
const SEARCH_MS = 20_000

export interface PartTimes {
  readonly part: number
  readonly fromMs: number
  readonly toMs: number
  readonly isLast: boolean
}

/** Where a recording is parted, so that no word is cut in two. */
export function partsOf(lengthMs: number, quiet: readonly Pause[]): PartTimes[] {
  const parts: PartTimes[] = []
  let fromMs = 0
  while (fromMs < lengthMs) {
    const wantedMs = fromMs + (parts.length === 0 ? FIRST_PART_MS : PART_MS)
    const toMs = lengthMs - wantedMs < SEARCH_MS ? lengthMs : quietPlace(wantedMs, quiet)
    parts.push({ part: parts.length, fromMs, toMs, isLast: toMs === lengthMs })
    fromMs = toMs
  }
  return parts
}

function quietPlace(wantedMs: number, quiet: readonly Pause[]): number {
  const near = quiet.filter(({ startMs, endMs }) => startMs >= wantedMs - SEARCH_MS && endMs <= wantedMs)
  const longest = near.reduce<Pause | undefined>((best, one) => best && best.endMs - best.startMs >= one.endMs - one.startMs ? best : one, undefined)
  return longest ? Math.round((longest.startMs + longest.endMs) / 2) : wantedMs
}
