import { ROW_STATUS, TOOL, type Approval, type ConnectionsEvent, type DeviceEvent, type HostEvent, type LatestOpening, type OpenDecision, type Product, type Receipt, type RowEvent, type Session, type Settings, type Site, type Tool, type Trace, type UpdateEvent, type WorkbenchBridge } from "@workbench/contracts"
import { useEffect, useReducer } from "react"

import { terminalViews } from "./terminal-views.ts"

declare global {
  interface Window {
    readonly workbench: WorkbenchBridge
  }
}

interface WorkbenchState {
  readonly computer: string
  readonly products: readonly Product[]
  readonly settings: Settings | undefined
  readonly fullscreen: boolean
  readonly rows: ReadonlyMap<string, RowEvent>
  readonly session: Session | undefined
  /** The background helper on this computer. */
  readonly device: DeviceEvent | undefined
  readonly update: UpdateEvent | undefined
  readonly sites: readonly Site[]
  readonly activeSite: string | undefined
  /** Why the open sites aren't saved for the next start. */
  readonly unsavedSites: string | undefined
  /** The records of the latest session, oldest first. */
  readonly receipts: readonly Receipt[]
  readonly latest: LatestOpening | undefined
  /** The record that is outlined on its site. */
  readonly trace: Trace | undefined
  readonly approval: Approval | undefined
  /** What closing the window would do to this, once the member tried to. */
  readonly closing: OpenDecision | undefined
  /** Tools that were ready when their last check ended. A check that runs now may still say otherwise. */
  readonly ready: ReadonlySet<string>
  /** Agents that were never connected to a product. */
  readonly missing: ConnectionsEvent["missing"]
}

const INITIAL: WorkbenchState = {
  computer: "",
  products: [],
  settings: undefined,
  fullscreen: false,
  rows: new Map(),
  session: undefined,
  device: undefined,
  update: undefined,
  sites: [],
  activeSite: undefined,
  unsavedSites: undefined,
  receipts: [],
  latest: undefined,
  trace: undefined,
  approval: undefined,
  closing: undefined,
  ready: new Set(),
  missing: [],
}

/** Mirrors the host's state. The window never decides what is installed or connected. */
export function useWorkbench(): WorkbenchState {
  const [state, receive] = useReducer(reduce, INITIAL)
  useEffect(() => window.workbench.subscribe(event => {
    terminalViews.receive(event)
    receive(event)
  }), [])
  return state
}

/** Agents and the helper belong to the computer. Everything else belongs to one agent's profile. */
export function rowKey(tool: Tool, agent: string): string {
  return tool === TOOL.claudeCode || tool === TOOL.codex || tool === TOOL.routines ? tool : `${agent}/${tool}`
}

function reduce(state: WorkbenchState, event: HostEvent): WorkbenchState {
  switch (event.type) {
    case "computer":
      return { ...state, computer: event.name, products: event.products }
    case "settings":
      return { ...state, settings: event.settings }
    case "window":
      return { ...state, fullscreen: event.fullscreen }
    case "row":
      return reduceRow(state, event)
    case "session":
      return { ...state, session: event.session }
    case "output":
      return state
    case "device":
      return { ...state, device: event }
    case "update":
      return { ...state, update: event }
    case "sites":
      return { ...state, sites: event.open, activeSite: event.active, unsavedSites: event.unsaved }
    case "receipts":
      return { ...state, receipts: event.receipts, latest: event.latest }
    case "trace":
      return { ...state, trace: event.trace }
    case "connections":
      return { ...state, missing: event.missing }
    case "approval":
      return { ...state, approval: event.approval }
    case "closing":
      return { ...state, closing: event.decision }
  }
}

function reduceRow(state: WorkbenchState, event: RowEvent): WorkbenchState {
  const key = rowKey(event.row.tool, event.profile.agent)
  const rows = new Map(state.rows).set(key, event)
  if (event.row.status === ROW_STATUS.checking) return { ...state, rows }
  const ready = new Set(state.ready)
  if (event.row.status === ROW_STATUS.ready) ready.add(key)
  else ready.delete(key)
  return { ...state, rows, ready }
}
