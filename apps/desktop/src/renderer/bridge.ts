import { ROW_STATUS, TOOL, type ConsoleList, type ConsoleQuestion, type DeviceEvent, type HostEvent, type LatestOpening, type Product, type Receipt, type RoutinesEvent, type RowEvent, type Session, type Settings, type Shell, type Site, type TabKey, type Tool, type ToolsState, type Trace, type UpdateEvent, type WorkbenchBridge } from "@workbench/contracts"
import { useEffect, useEffectEvent, useReducer } from "react"

import { terminalViews } from "./terminal-views.ts"

declare global {
  interface Window {
    readonly workbench: WorkbenchBridge
  }
}

/** What happened in a tab of the console while another one was on screen. */
export type News = "changed" | "ended"

/** The records and lists that the agent of one tab put into the console, oldest first. */
export interface Changes {
  readonly receipts: readonly Receipt[]
  readonly lists: readonly ConsoleList[]
  readonly latest?: LatestOpening | undefined
}

interface WorkbenchState {
  readonly computer: string
  readonly products: readonly Product[]
  readonly settings: Settings | undefined
  readonly fullscreen: boolean
  readonly rows: ReadonlyMap<string, RowEvent>
  /** The tabs of the console. */
  readonly sessions: readonly Session[]
  readonly activeSession: string | undefined
  readonly news: ReadonlyMap<string, News>
  readonly shells: readonly Shell[]
  /** The member's own folder. */
  readonly home: string
  /** Where a tab starts while the member has used no folder. */
  readonly start: string
  /** The background helper on this computer. */
  readonly device: DeviceEvent | undefined
  /** The routines of every product, as this computer stands to them. */
  readonly routines: RoutinesEvent | undefined
  readonly update: UpdateEvent | undefined
  /** How often a page asked for a newer Workbench that is ready now. */
  readonly restartsWanted: number
  /** Missing while this member isn't offered them. */
  readonly videoTools: ToolsState | undefined
  /** One for every product, signed in or not. */
  readonly sites: readonly Site[]
  readonly activeSite: string | undefined
  /** Why the sign-ins aren't saved for the next start. */
  readonly unsavedSites: string | undefined
  /** By the tab of the console. */
  readonly changes: ReadonlyMap<string, Changes>
  /** By the tab of the console. */
  readonly questions: ReadonlyMap<string, readonly ConsoleQuestion[]>
  /** The record that is outlined on its site. */
  readonly trace: Trace | undefined
  /** Tools that were ready when their last check ended. A check that runs now may still say otherwise. */
  readonly ready: ReadonlySet<string>
}

const INITIAL: WorkbenchState = {
  computer: "",
  products: [],
  settings: undefined,
  fullscreen: false,
  rows: new Map(),
  sessions: [],
  activeSession: undefined,
  news: new Map(),
  shells: [],
  home: "",
  start: "",
  device: undefined,
  routines: undefined,
  update: undefined,
  restartsWanted: 0,
  videoTools: undefined,
  sites: [],
  activeSite: undefined,
  unsavedSites: undefined,
  changes: new Map(),
  questions: new Map(),
  trace: undefined,
  ready: new Set(),
}

/**
 * Mirrors the host's state. The window never decides what is installed or connected.
 *
 * @param sitesWanted Hears that a link from outside opened a page of a site.
 */
export function useWorkbench(sitesWanted: () => void): WorkbenchState {
  const [state, receive] = useReducer(reduce, INITIAL)
  const wanted = useEffectEvent(sitesWanted)
  useEffect(() => window.workbench.subscribe(event => {
    terminalViews.receive(event)
    receive(event)
    if (event.type === "sitesWanted") wanted()
  }), [])
  return state
}

export function useTabKeys(hear: (key: TabKey) => void): void {
  const heard = useEffectEvent(hear)
  useEffect(() => window.workbench.hearKeys(key => heard(key)), [])
}

/** Asks every product for its routines again. They arrive as an event. */
export function refreshRoutines(): void {
  void window.workbench.routines({ action: "refresh" })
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
    case "sessions":
      return reduceSessions(state, event.sessions, event.active)
    case "shells":
      return { ...state, shells: event.shells, home: event.home, start: event.start }
    case "output":
      return state
    case "device":
      return { ...state, device: event }
    case "routines":
      return { ...state, routines: event }
    case "update":
      return { ...state, update: event }
    case "restartWanted":
      return { ...state, restartsWanted: state.restartsWanted + 1 }
    case "sitesWanted":
      return state
    case "videoTools":
      return { ...state, videoTools: event.tools }
    case "sites":
      return { ...state, sites: event.tabs, activeSite: event.active, unsavedSites: event.unsaved }
    case "receipts":
      return reduceReceipts(state, event)
    case "questions":
      return { ...state, questions: new Map(state.questions).set(event.session, event.questions) }
    case "trace":
      return { ...state, trace: event.trace }
  }
}

/** Looking at a tab ends its news. A tab that is gone takes everything along. */
function reduceSessions(state: WorkbenchState, sessions: readonly Session[], active: string | undefined): WorkbenchState {
  const stays = ([id]: readonly [string, unknown]) => sessions.some(session => session.id === id)
  const news = new Map([...state.news].filter(stays))
  for (const { id, agent, exitCode } of state.sessions) {
    const now = sessions.find(session => session.id === id)
    if (id !== active && now && (agent && !now.agent || exitCode === undefined && now.exitCode !== undefined)) news.set(id, "ended")
  }
  if (active !== undefined) news.delete(active)
  return { ...state, sessions, activeSession: active, news, changes: new Map([...state.changes].filter(stays)), questions: new Map([...state.questions].filter(stays)) }
}

function reduceReceipts(state: WorkbenchState, { session, receipts, lists, latest }: Extract<HostEvent, { type: "receipts" }>): WorkbenchState {
  const changes = new Map(state.changes).set(session, { receipts, lists, latest })
  // Only a saved change is news. A list or a record that was shown changes nothing.
  const saved = (all: readonly Receipt[] | undefined) => all?.filter(({ saved }) => saved).at(-1)?.at ?? 0
  const isNew = saved(receipts) > saved(state.changes.get(session)?.receipts)
  return { ...state, changes, ...(isNew && session !== state.activeSession && { news: new Map(state.news).set(session, "changed") }) }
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
