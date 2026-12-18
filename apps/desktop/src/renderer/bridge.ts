import { TOOL, type HostEvent, type Product, type RowEvent, type Settings, type Site, type Tool, type WorkbenchBridge } from "@workbench/contracts"
import { useEffect, useReducer } from "react"

declare global {
  interface Window {
    readonly workbench: WorkbenchBridge
  }
}

interface WorkbenchState {
  readonly computer: string
  readonly products: readonly Product[]
  readonly settings: Settings | undefined
  readonly rows: ReadonlyMap<string, RowEvent>
  readonly sites: readonly Site[]
  readonly activeSite: string | undefined
}

const INITIAL: WorkbenchState = {
  computer: "",
  products: [],
  settings: undefined,
  rows: new Map(),
  sites: [],
  activeSite: undefined,
}

/** Mirrors the host's state. The window never decides what is installed or connected. */
export function useWorkbench(): WorkbenchState {
  const [state, receive] = useReducer(reduce, INITIAL)
  useEffect(() => window.workbench.subscribe(receive), [])
  return state
}

/** Optional tools belong to one agent's profile. Agents and the helper belong to the computer. */
export function rowKey(tool: Tool, agent: string): string {
  return tool === TOOL.last30days || tool === TOOL.treg ? `${agent}/${tool}` : tool
}

function reduce(state: WorkbenchState, event: HostEvent): WorkbenchState {
  switch (event.type) {
    case "computer":
      return { ...state, computer: event.name, products: event.products }
    case "settings":
      return { ...state, settings: event.settings }
    case "row":
      return { ...state, rows: new Map(state.rows).set(rowKey(event.row.tool, event.profile.agent), event) }
    case "sites":
      return { ...state, sites: event.open, activeSite: event.active }
  }
}
