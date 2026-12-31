import type { ExportOrder } from "@workbench/contracts"

import type { SoundPartJob, SoundPartFacts } from "./video-engine.ts"

/** How loud a finished film is, and what its next try does differently. BS.1770 says how it is reckoned: https://www.itu.int/rec/R-REC-BS.1770 */

export type Loudness = NonNullable<SoundPartJob["loudness"]>
type WantedLoudness = NonNullable<ExportOrder["loudness"]>

/** Loudness is measured over 400 ms, begun anew with every value. */
const VALUES_FOR_A_BLOCK = 4
/** What a sound at 0 LUFS is over its energy. */
const OFFSET_DB = -0.691
/** What is under this is silence. */
const SILENT_LUFS = -70
/** What is so much quieter than the rest isn't counted, or every pause would make a film quieter. */
const QUIET_PART_DB = -10
/** Nobody hears a difference of this much. */
const CLOSE_ENOUGH_DB = 0.5
/** A film is made louder and turned down in steps of this much, so that a word less rarely changes how all of it is made. */
const STEP_DB = 0.5
/** Encoding moves a peak by about this much, up or down. */
const PEAK_MARGIN_DB = 0.1
/** What needs more than this is no speech, but the noise of a quiet room. */
const MOST_LIFT_DB = 30
/** A nearly flat response can be encoder noise. Limit the estimate to eight times the missing loudness. */
const MOST_COMPENSATION = 8

/** Loudness at the limiter's output, before the separate adjustment for true peak. */
export interface HeardLift {
  readonly liftDb: number
  readonly lufs: number
}

/** How loud a film is in LUFS, by the energy of its parts in their order. Null for one in which nothing is heard. */
export function lufsOf(energy: readonly number[]): number | null {
  const blocks = Array.from({ length: Math.max(1, energy.length - VALUES_FOR_A_BLOCK + 1) }, (_, first) => energy.slice(first, first + VALUES_FOR_A_BLOCK).reduce((sum, value) => sum + value, 0) / VALUES_FOR_A_BLOCK)
  const silent = 10 ** ((SILENT_LUFS - OFFSET_DB) / 10)
  const heard = meanOver(blocks, silent)
  const loud = heard === null ? null : meanOver(blocks, Math.max(silent, heard * 10 ** (QUIET_PART_DB / 10)))
  return loud === null ? null : OFFSET_DB + 10 * Math.log10(loud)
}

/**
 * What the next try does differently, or nothing when this one is right. A peak that is too high is turned down behind the
 * limiter: more or less before it leaves the peak where it is. What that takes away is made up for in the same go.
 */
export function corrected({ liftDb, turnedDownDb }: Loudness, parts: readonly Pick<SoundPartFacts, "energy" | "peakDb">[], wanted: WantedLoudness, previous?: HeardLift): { readonly loudness: Loudness, readonly heard: HeardLift } | undefined {
  const lufs = lufsOf(parts.flatMap(({ energy }) => energy))
  if (lufs === null) return undefined
  const peakDb = Math.max(...parts.map(part => part.peakDb ?? -Infinity))
  const down = peakDb > wanted.peakDb ? inSteps(turnedDownDb + peakDb - wanted.peakDb + PEAK_MARGIN_DB, Math.ceil) : turnedDownDb
  const heard = { liftDb, lufs: lufs + turnedDownDb }
  const missingDb = wanted.lufs - heard.lufs + down
  const extraDb = missingDb * compensation(heard, previous)
  const lift = Math.abs(missingDb) > CLOSE_ENOUGH_DB ? Math.min(Math.max(MOST_LIFT_DB, liftDb), inSteps(liftDb + extraDb, Math.round)) : liftDb
  return lift === liftDb && down === turnedDownDb ? undefined : { loudness: { liftDb: lift, turnedDownDb: down }, heard }
}

/** If a 1 dB lift gained only 0.2 LUFS under the limiter, the next 0.6 LUFS needs about 3 dB. */
function compensation(now: HeardLift, previous?: HeardLift): number {
  if (!previous || now.lufs === previous.lufs) return 1
  const liftPerDb = (now.liftDb - previous.liftDb) / (now.lufs - previous.lufs)
  return Math.min(MOST_COMPENSATION, Math.max(1, liftPerDb))
}

function inSteps(decibels: number, round: (steps: number) => number): number {
  return round(decibels / STEP_DB) * STEP_DB
}

/** The mean of the values that are over another one. Null when none is. */
function meanOver(values: readonly number[], least: number): number | null {
  const over = values.filter(value => value > least)
  return over.length === 0 ? null : over.reduce((sum, value) => sum + value, 0) / over.length
}
