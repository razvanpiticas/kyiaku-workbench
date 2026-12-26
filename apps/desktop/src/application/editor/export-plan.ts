import type { ExportOrder } from "@workbench/contracts"

/** What becomes of one stretch of a film: its pictures are here from before, or the page draws them. */
export interface PlannedStretch {
  readonly from: "Kept" | "Drawn"
  readonly index: number
  /** What it is kept by. Missing in the order of an older page, whose stretches are kept nowhere. */
  readonly key: string | undefined
  /** How many pictures it holds. */
  readonly frames: number
  /** How many of them the film shows. The others stand where a run of a recording ends. */
  readonly uses: number
}

/** Where the pictures of a film come from, in its order. */
export function planOf({ stretches }: Pick<ExportOrder, "stretches">, isKept: (key: string) => boolean): PlannedStretch[] {
  return stretches.map(({ fromFrame, toFrame, key, frames = toFrame - fromFrame }, index) => {
    const uses = toFrame - fromFrame
    if (uses < 1 || frames < uses) throw new Error(`Stretch ${index} of a film gives ${uses} of its ${frames} pictures`)
    return { from: key !== undefined && isKept(key) ? "Kept" : "Drawn", index, key, frames, uses }
  })
}

/** Whether a page ordered the film that knows its stretches by what they show. */
export function keysOf({ stretches }: Pick<ExportOrder, "stretches">): string[] | undefined {
  const keys = stretches.flatMap(({ key }) => key ?? [])
  return keys.length === stretches.length ? keys : undefined
}
