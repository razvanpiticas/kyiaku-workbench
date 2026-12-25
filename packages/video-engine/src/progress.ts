import type { RunningProgram } from "./running-program.ts"

/** Lets ffmpeg say how far it is on its own output. */
export const SAYS_PROGRESS = ["-progress", "pipe:1"] as const
/** How far that is, in microseconds of what it writes. */
const PROGRESS = /^out_time_us=(\d+)$/gm

/** Hears which share of a file of this length ffmpeg has written. */
export function hearProgress(program: RunningProgram, lengthMs: number, onShare: (share: number) => void): void {
  program.output.on("data", (text: Buffer) => {
    const doneMs = Math.max(0, ...[...text.toString("utf8").matchAll(PROGRESS)].map(([, us]) => Number(us) / 1000))
    if (doneMs > 0) onShare(Math.min(1, doneMs / lengthMs))
  })
}
