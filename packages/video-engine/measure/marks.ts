import { z } from "zod"

/** The "um"s that a person marked by hand while listening. Times stand on the recording, in milliseconds. */
export const Marks = z.object({
  version: z.literal(1),
  recordings: z.record(z.string(), z.object({
    fromMs: z.number().int().nonnegative(),
    toMs: z.number().int().positive(),
    isDone: z.boolean(),
    marks: z.array(z.number().nonnegative()),
  })),
})
export type Marks = z.infer<typeof Marks>

interface Stretch {
  readonly startMs: number
  readonly endMs: number
}

export interface Matched {
  readonly marked: number
  readonly found: number
  readonly right: number
}

/** A word time may be this early or late. */
const SLACK_MS = 300
/** A person presses the key after the "um", not on it. */
const LATE_PRESS_MS = 1200

/** Pairs each mark with one found stretch, in the order of time. */
export function matchMarks(marks: readonly number[], found: readonly Stretch[]): Matched {
  const free = [...found].sort((a, b) => a.startMs - b.startMs)
  let right = 0
  for (const atMs of [...marks].sort((a, b) => a - b)) {
    const index = free.findIndex(({ startMs, endMs }) => atMs >= startMs - SLACK_MS && atMs <= endMs + LATE_PRESS_MS)
    if (index < 0) continue
    free.splice(0, index + 1)
    right += 1
  }
  return { marked: marks.length, found: found.length, right }
}
