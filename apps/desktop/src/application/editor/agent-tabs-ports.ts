import type { Agent, AgentState, AgentTab, Result, Session } from "@workbench/contracts"

import type { FailureReason } from "./agent-failure.ts"

export interface ConsoleWatcher {
  /** An agent began or ended, a tab came or went, or a question of Workbench was asked or answered. */
  changed(): void
  /** What the terminal of a tab shows of its agent now. */
  told(tab: string, state: AgentState): void
  /** The member's own keys in a tab. */
  typed(tab: string, data: string): void
}

/** The tabs of the console, as what steers an agent for the founder needs them. */
export interface Console {
  /** Every tab, in the order the member sees them. */
  readonly tabs: readonly Session[]
  /** Whether a question of Workbench waits for an answer in this tab. */
  asks(tab: string): boolean
  /** Opens a tab with an agent, in Workbench's own folder. */
  open(agent: Agent): Promise<Result<Session>>
  /** Brings a tab to the front. */
  select(tab: string): void
  /** Types into a tab for Workbench itself. It never counts as the member's own keys. */
  hand(tab: string, data: string): void
  watch(watcher: ConsoleWatcher): () => void
}

/** What an agent does on one project between its start and its end, as the product knows it. */
export interface TabWork {
  readonly projectId: string
  readonly runId: string
}

/** What the agent of a tab does, for the work it is in. */
export interface TabStanding {
  /** The agent, as the member knows it. */
  readonly program: AgentTab["agent"]
  readonly does: "Works" | "Waits" | "Rests" | "Failed" | "Unknown"
  /** It works and gets nowhere, because it has no connection. */
  readonly isOffline: boolean
  /** Its own words about a failure. */
  readonly says: string | null
}

/** Why the work of an agent in a tab ended before it was done, in the words that the product keeps. */
export type LostReason = "TabClosed" | "ProgramEnded" | "Rested" | "PageClosed" | FailureReason
/** What an agent waits for before it can go on: an answer in its tab, or that the project is opened. */
export type WaitsFor = "Answer" | "Page"

/** Tells the product, as the member, what became of the agents in the tabs. What isn't heard at once is told again. */
export interface WorkReports {
  standing(work: TabWork, program: string, waitsFor: WaitsFor | null): void
  lost(work: TabWork, reason: LostReason, says: string | null, worksAgainAt: Date | null): void
}

/** The projects of the video editor that are open in the product's view, whether the member sees it now or not. */
export interface ProjectOpen {
  isOpen(projectId: string): boolean
  /** Whether the member left it since then, by themselves and for the last time. A page that an agent led away is none that they left. */
  wasLeftSince(projectId: string, sinceMs: number): boolean
  /** Where an address leads: to the project's own page, to another page of its product, or elsewhere. */
  leadsTo(address: string, projectId: string): "Project" | "Product" | "Elsewhere"
  /** Resolves true once the project is open, and false when nobody waits any more. */
  opened(projectId: string, signal: AbortSignal): Promise<boolean>
  /** Hears whenever the view shows another page, until the returned function runs. */
  watch(watcher: () => void): () => void
}
