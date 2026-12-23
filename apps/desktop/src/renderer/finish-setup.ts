import { ROW_STATUS, TOOL, type Agent, type RoutineNeed, type RowEvent, type Site, type Tool } from "@workbench/contracts"
import { useEffect, useEffectEvent, useState } from "react"

import { rowKey } from "./bridge.ts"

/** The routine whose panel the member left to finish setup, as it was then. */
export interface OpenPanel {
  readonly routine: string
  readonly agent: Agent
}

/** The row in Settings that a need is met at. */
export type SetupRow = { readonly tool: Tool } | { readonly product: string }

interface Unfinished {
  /** Missing when they wanted to run it once. Nothing starts by itself then. */
  readonly panel: OpenPanel | undefined
  readonly row: SetupRow
  /** What the row said when the member left. It may be older than the need. */
  readonly before: RowEvent | undefined
  /** The version of the agent that is too old, whatever else its row says. */
  readonly old: string | undefined
}

/** The way from a routine's panel to the row in Settings that it needs, and back once that row is ready. */
export interface FinishingSetup {
  /** The row that is needed now. */
  readonly row: SetupRow | undefined
  /** The panel that is open again. */
  readonly panel: OpenPanel | undefined
  readonly begin: (need: RoutineNeed, panel: OpenPanel | undefined) => void
  /** Whoever goes elsewhere by hand comes back to nothing. */
  readonly forget: () => void
}

export function useFinishingSetup(rows: ReadonlyMap<string, RowEvent>, sites: readonly Site[], back: () => void): FinishingSetup {
  const [unfinished, setUnfinished] = useState<Unfinished>()
  const [panel, setPanel] = useState<OpenPanel>()
  const isReady = unfinished !== undefined && isRowReady(unfinished, rows, sites)
  const comeBack = useEffectEvent(() => {
    setPanel(unfinished?.panel)
    setUnfinished(undefined)
    back()
  })
  useEffect(() => { if (isReady) comeBack() }, [isReady])
  return {
    row: unfinished?.row,
    panel,
    begin: (need, left) => {
      const row = rowOf(need)
      setUnfinished({ panel: left, row, before: "tool" in row ? rows.get(keyOf(row.tool)) : undefined, old: need.kind === "tooOld" ? need.version : undefined })
    },
    forget: () => {
      setUnfinished(undefined)
      setPanel(undefined)
    },
  }
}

function isRowReady({ row, before, old }: Unfinished, rows: ReadonlyMap<string, RowEvent>, sites: readonly Site[]): boolean {
  if ("product" in row) return sites.some(({ product, access, account }) => product === row.product && access === "member" && account !== undefined)
  const now = rows.get(keyOf(row.tool))
  return now !== before && now?.row.status === ROW_STATUS.ready && (old === undefined || now.row.version !== old)
}

function rowOf(need: RoutineNeed): SetupRow {
  switch (need.kind) {
    case "background": return { tool: TOOL.routines }
    case "signIn": return { product: need.product }
    case "missing":
    case "signedOut":
    case "tooOld":
    case "unread": return { tool: need.agent }
  }
}

/** The agents and the helper have one row, whatever agent is chosen. */
const keyOf = (tool: Tool) => rowKey(tool, tool)
