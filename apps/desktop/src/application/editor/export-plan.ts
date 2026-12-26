import type { ExportOrder } from "@workbench/contracts"

import type { CopySource, CopySources } from "./copied-recordings.ts"
import { LOOKED_UP_PICTURES } from "./export-pace.ts"

/** What becomes of one stretch of a film: its pictures are taken out of a recording as they are, they are here from before, or the page draws them. */
export interface PlannedStretch {
  readonly from: "Copied" | "Kept" | "Drawn"
  readonly index: number
  /** What it is kept by. Missing in the order of an older page, whose stretches are kept nowhere. */
  readonly key: string | undefined
  /** How many pictures it holds. */
  readonly frames: number
  /** How many of them the film shows. The others stand where a run of a recording ends. */
  readonly uses: number
  /** Where a copied one lies: from this picture of the recording on. */
  readonly copied?: { readonly source: CopySource, readonly fromPicture: number }
  /** Whether whoever draws it has to find its first picture in a file. */
  readonly isLookedUp: boolean
}

/**
 * Where the pictures of a film come from, in its order. All stretches of a recording are copied that the page says can be, or none:
 * only the first of several side by side begins with a picture that needs no other.
 *
 * @param sources The recordings that may be copied from.
 */
export function planOf({ stretches }: Pick<ExportOrder, "stretches">, isKept: (key: string) => boolean, sources: CopySources): PlannedStretch[] {
  const planned: PlannedStretch[] = []
  const longest = stretches.reduce((most, { fromFrame, toFrame, frames = toFrame - fromFrame }) => Math.max(most, frames), 0)
  for (const [index, { fromFrame, toFrame, key, frames = toFrame - fromFrame, copied }] of stretches.entries()) {
    const uses = toFrame - fromFrame
    if (uses < 1 || frames < uses) throw new Error(`Stretch ${index} of a film gives ${uses} of its ${frames} pictures`)
    const before = planned.at(-1)
    // Whoever has just drawn a whole stretch goes on where it ended. A shorter one mostly ends at a cut.
    const isLookedUp = before?.from !== "Drawn" || before.frames < longest
    const source = copied && sources.get(copied.recording)
    planned.push(copied && source
      ? { from: "Copied", index, key, frames, uses, copied: { source, fromPicture: copied.fromPicture }, isLookedUp }
      : { from: key !== undefined && isKept(key) ? "Kept" : "Drawn", index, key, frames, uses, isLookedUp })
  }
  return planned
}

/** How much drawing it takes, in pictures. */
export function drawingOf({ frames, isLookedUp }: PlannedStretch): number {
  return frames + (isLookedUp ? LOOKED_UP_PICTURES : 0)
}

/** How large the pictures of a copied one are, as the recording has them. */
export function copiedBytesOf({ copied, uses }: PlannedStretch): number {
  return copied ? copied.source.bytes.subarray(copied.fromPicture, copied.fromPicture + uses).reduce((sum, bytes) => sum + bytes, 0) : 0
}

/** What of it the page draws. The same pictures twice in one film are drawn once. */
export function drawnOnce(plan: readonly PlannedStretch[]): PlannedStretch[] {
  const drawn = new Set<string | number>()
  return plan.filter(({ from, key, index }) => {
    const name = key ?? index
    if (from !== "Drawn" || drawn.has(name)) return false
    drawn.add(name)
    return true
  })
}

/** Whether a page ordered the film that knows its stretches by what they show. */
export function keysOf({ stretches }: Pick<ExportOrder, "stretches">): string[] | undefined {
  const keys = stretches.flatMap(({ key }) => key ?? [])
  return keys.length === stretches.length ? keys : undefined
}
