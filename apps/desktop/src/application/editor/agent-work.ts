import { z } from "zod"

import type { PageStep } from "../page-tools.ts"
import { failureOf } from "./agent-failure.ts"
import type { LostReason, ProjectOpen, TabStanding, TabWork, WaitsFor, WorkReports } from "./agent-tabs-ports.ts"

/** A call of an agent to the product that edits videos. */
export interface AgentCall {
  readonly tool: string
  readonly request: Readonly<Record<string, unknown>>
}

/** The same, once the product answered it. */
export interface AnsweredCall extends AgentCall {
  readonly isRefused: boolean
  readonly answer: unknown
}

interface AgentWorkDependencies {
  readonly reports: WorkReports
  readonly pages: Pick<ProjectOpen, "isOpen" | "wasLeftSince" | "leadsTo">
  /** Another agent works, or one of them does no more. */
  readonly changed: () => void
}

interface OpenWork extends TabWork {
  readonly isFirstCut: boolean
  /** When the agent began with what led to this work: the member may have asked for it and left the project a moment later. */
  readonly sinceMs: number
  /** What the product heard last. Undefined before the first time. */
  told: WaitsFor | null | undefined
  /** Runs while the agent rests and hasn't ended its work, or can't go on with it. */
  rest: NodeJS.Timeout | undefined
}

/** An agent that has to see a project which nobody has open. */
interface PageWait {
  readonly projectId: string
  /** When it asked for the first time. */
  readonly sinceMs: number
  /** Nothing else goes on for it meanwhile. */
  isNow: boolean
}

const startedSchema = z.object({ id: z.uuid(), editProject: z.object({ id: z.uuid() }), operationCode: z.string().nullish() })
/** How the product refuses a call that names work which is over. */
const endedSchema = z.object({ code: z.literal("CONFLICT"), fields: z.array(z.object({ name: z.string() })) })
const START = "start_run"
const RUN_ID = "runId"
/** The tools that end work, and what each calls it. */
const ENDS: ReadonlyMap<string, string> = new Map([["end_run", RUN_ID], ["pause_run", RUN_ID], ["cancel_run", "targetRunId"]])
const FIRST_CUT = "first-cut"
/** What can follow a link of a page. */
const PRESSES: ReadonlySet<PageStep["action"]> = new Set(["click", "type", "press"])

/** An agent between two calls rests for a moment. One that rests this long has stopped. */
const RESTED_MS = 20_000
/** A connection that is back sooner is no news. After this the founder reads it within a minute. */
const OFFLINE_MS = 35_000
/** Nobody opened the project for so long. */
export const PAGE_CLOSED_MS = 20 * 60_000
/** Without a word for ten minutes the product counts an agent as gone. */
const TOLD_EVERY_MS = 60_000

/** What an agent hears whose work the founder stopped. */
export const STOPPED_BY_FOUNDER = "The founder stopped this work. Say in one sentence that you stopped, and end your turn. Only their word starts you again."
/** What an agent hears that would open the project it works on for itself. */
const LEFT_BY_FOUNDER = "The founder left the project that you work on. Leave the page as it is: they open the project when they want to, and read in their list of projects that you wait for it. look_at_moments goes on by itself then. Another page that they ask you for you can open by its address."
const NO_FILE_IN_A_FIRST_CUT = "A first cut makes no file: the founder looks at it first. End this work, and export only when they ask for the file then."

/**
 * Which tab's agent works on which project, what it waits for and why it stopped. That it works it takes from what the product
 * answered to the agent, never from what stands in a tab. The rest is what the console and the product's view show.
 */
export class AgentWork {
  readonly #deps: AgentWorkDependencies
  readonly #works = new Map<string, OpenWork>()
  readonly #standings = new Map<string, TabStanding>()
  /** When each agent last began to do something: with what led to its work, once that has ended. */
  readonly #turns = new Map<string, number>()
  readonly #pageWaits = new Map<string, PageWait>()
  /** The tab whose agent worked on a project last, or that the founder chose for it since. */
  readonly #last = new Map<string, string>()
  /** The runs that the founder stopped here, until one of them goes on. */
  readonly #stopped = new Set<string>()
  /** The tabs of which the agent may still be at work that the founder stopped. */
  readonly #stoppedTabs = new Set<string>()
  #minutes: NodeJS.Timeout | undefined

  constructor(deps: AgentWorkDependencies) {
    this.#deps = deps
  }

  /** Whether any agent works on any project. */
  get isGoing(): boolean {
    return this.#works.size > 0
  }

  workOf(tab: string): TabWork | undefined {
    const work = this.#works.get(tab)
    return work && { projectId: work.projectId, runId: work.runId }
  }

  /** The tab in which a run goes on. */
  tabOf(runId: string): string | undefined {
    return [...this.#works].find(([, work]) => work.runId === runId)?.[0]
  }

  lastOn(projectId: string): string | undefined {
    return this.#last.get(projectId)
  }

  /** The founder wants the agent of this tab for a project, whoever worked on it before. */
  chosen(projectId: string, tab: string): void {
    this.#last.set(projectId, tab)
  }

  heard(tab: string, { tool, request, isRefused, answer }: AnsweredCall): void {
    this.#goesOnWithoutThePage(tab)
    if (isRefused) {
      const refused = endedSchema.safeParse(answer)
      if (refused.success && refused.data.fields.some(({ name }) => name === RUN_ID)) this.over(request[RUN_ID])
    } else if (tool === START) {
      const started = startedSchema.safeParse(answer)
      // A run on a channel is no work on a video.
      if (started.success) this.#begin(tab, { projectId: started.data.editProject.id, runId: started.data.id }, started.data.operationCode === FIRST_CUT)
    } else {
      const named = ENDS.get(tool)
      if (named !== undefined) this.over(request[named])
    }
    // One that calls doesn't rest, whatever its tab says.
    this.#follow(tab)
  }

  /** What the agent of a tab does now. */
  stands(tab: string, standing: TabStanding): void {
    const { program, does, isOffline, says } = this.#standings.get(tab) ?? {}
    if (standing.does === "Works" && does !== "Works" && does !== "Waits") this.#turns.set(tab, Date.now())
    if (program === standing.program && does === standing.does && isOffline === standing.isOffline && says === standing.says) return
    this.#standings.set(tab, standing)
    const isOver = standing.does === "Rests" || standing.does === "Failed"
    if (isOver) {
      this.#stoppedTabs.delete(tab)
      this.#pageWaits.delete(tab)
    }
    if (standing.does === "Failed" && this.#works.has(tab)) {
      const { reason, worksAgainAt } = failureOf(standing.says, new Date())
      this.#lose(tab, reason, standing.says, worksAgainAt)
    } else {
      this.#follow(tab)
      this.#tell(tab)
    }
  }

  /** The agent of this tab is gone. */
  left(tab: string, reason: "TabClosed" | "ProgramEnded"): void {
    this.#standings.delete(tab)
    this.#stoppedTabs.delete(tab)
    this.#pageWaits.delete(tab)
    for (const [projectId, last] of this.#last) if (last === tab) this.#last.delete(projectId)
    this.#lose(tab, reason)
    this.#turns.delete(tab)
  }

  /** The founder stopped a run. Nothing of it passes from now on. */
  stopped(runId: string): void {
    this.#stopped.add(runId)
    const tab = this.tabOf(runId)
    if (tab === undefined) return
    const does = this.#standings.get(tab)?.does
    if (does !== "Rests" && does !== "Failed") this.#stoppedTabs.add(tab)
    this.#pageWaits.delete(tab)
    this.#remove(tab)
  }

  /** The product says that a run has ended. */
  over(runId: unknown): void {
    const tab = typeof runId === "string" ? this.tabOf(runId) : undefined
    if (tab !== undefined) this.#remove(tab)
  }

  /** Why a call to the product may not pass. */
  refusalFor(tab: string, { tool, request }: AgentCall): string | undefined {
    const runId = request[RUN_ID]
    // One that works on after the stop would put itself back to work by this, as the same run or as another one.
    const beginsAgain = tool === START && request["editProjectId"] !== undefined && this.#stoppedTabs.has(tab)
    return beginsAgain || (typeof runId === "string" && this.#stopped.has(runId)) ? STOPPED_BY_FOUNDER : undefined
  }

  /** The founder sent something in a tab whose agent never says what it does. Whatever it does from now on is their word. */
  asked(tab: string): void {
    this.#stoppedTabs.delete(tab)
  }

  /** Why an agent may do nothing with the videos of this computer now. */
  videoRefusalFor(tab: string, makesFile: boolean): string | undefined {
    if (this.#stoppedTabs.has(tab)) return STOPPED_BY_FOUNDER
    return makesFile && this.#works.get(tab)?.isFirstCut ? NO_FILE_IN_A_FIRST_CUT : undefined
  }

  /**
   * Whether an agent may open the project itself. Once the member left it during this work, nobody takes them back to it. An agent
   * that led them away from it itself may lead them back. One without work on it, or whose work has ended, goes by when it last began to do something.
   */
  mayOpen(tab: string, projectId: string): boolean {
    const [work, wait] = [this.#works.get(tab), this.#pageWaits.get(tab)]
    // It heard already that nobody opened the project.
    if (wait?.projectId === projectId && leftOf(wait) === 0) return false
    const sinceMs = work?.projectId === projectId ? work.sinceMs : this.#turns.get(tab)
    return sinceMs === undefined || !this.#deps.pages.wasLeftSince(projectId, sinceMs)
  }

  /**
   * Why an agent may not steer the page that the member sees: it could take them back to a project that they left while it works there.
   * @param isOnProduct Whether the member sees a page of the product that edits videos. A press anywhere else leads nowhere near the project.
   */
  pageRefusalFor(tab: string, steps: readonly PageStep[], isOnProduct: boolean): string | undefined {
    const projectId = this.#works.get(tab)?.projectId
    if (projectId === undefined || this.#deps.pages.isOpen(projectId) || this.mayOpen(tab, projectId)) return undefined
    return this.#canLeadTo(projectId, steps, isOnProduct) ? LEFT_BY_FOUNDER : undefined
  }

  #canLeadTo(projectId: string, steps: readonly PageStep[], isOnProduct: boolean): boolean {
    let isThere = isOnProduct
    for (const step of steps) {
      if (step.action === "navigate") {
        const to = this.#deps.pages.leadsTo(step.webUrl, projectId)
        if (to === "Project") return true
        isThere = to === "Product"
      } else if (isThere && PRESSES.has(step.action)) return true
    }
    return false
  }

  /**
   * An agent has to see a project that isn't open.
   * @returns How long it may still wait, in milliseconds. Its work is over once nothing is left of that.
   */
  waitsForPage(tab: string, projectId: string): number {
    const known = this.#pageWaits.get(tab)
    const wait = known?.projectId === projectId ? known : { projectId, sinceMs: Date.now(), isNow: true }
    wait.isNow = true
    this.#pageWaits.set(tab, wait)
    const leftMs = leftOf(wait)
    if (leftMs === 0 && this.#works.get(tab)?.projectId === projectId) this.#lose(tab, "PageClosed")
    else this.#tell(tab)
    return leftMs
  }

  /** The product's view shows another page. */
  pagesMoved(): void {
    for (const [tab, { projectId }] of this.#pageWaits) {
      if (!this.#deps.pages.isOpen(projectId)) continue
      this.#pageWaits.delete(tab)
      this.#tell(tab)
    }
  }

  dispose(): void {
    clearInterval(this.#minutes)
    for (const { rest } of this.#works.values()) clearTimeout(rest)
    this.#works.clear()
  }

  #begin(tab: string, work: TabWork, isFirstCut: boolean): void {
    this.#stopped.delete(work.runId)
    this.#stoppedTabs.delete(tab)
    this.#pageWaits.delete(tab)
    const sinceMs = this.#turns.get(tab) ?? Date.now()
    // Work that was stopped may go on in another tab, as the same run.
    for (const other of [this.tabOf(work.runId), tab]) if (other !== undefined) this.#take(other)
    this.#works.set(tab, { ...work, isFirstCut, sinceMs, told: undefined, rest: undefined })
    this.#last.set(work.projectId, tab)
    this.#minutes ??= setInterval(() => this.#everyMinute(), TOLD_EVERY_MS)
    this.#tell(tab)
    this.#deps.changed()
  }

  /** Counts how long the agent of a tab rests with its work not ended, or gets nowhere without a connection. */
  #follow(tab: string): void {
    const work = this.#works.get(tab)
    if (!work) return
    clearTimeout(work.rest)
    const { does, isOffline } = this.#standings.get(tab) ?? {}
    if (does === "Rests" || does === "Failed") work.rest = setTimeout(() => this.#lose(tab, "Rested"), RESTED_MS)
    else work.rest = does === "Works" && isOffline ? setTimeout(() => this.#lose(tab, "NoInternet"), OFFLINE_MS) : undefined
  }

  #goesOnWithoutThePage(tab: string): void {
    const wait = this.#pageWaits.get(tab)
    if (!wait?.isNow) return
    wait.isNow = false
    this.#tell(tab)
  }

  /** Tells the product what the agent waits for, when that is something else than it was. */
  #tell(tab: string, isEveryTime = false): void {
    const [work, standing] = [this.#works.get(tab), this.#standings.get(tab)]
    if (!work || !standing) return
    const waitsFor = standing.does === "Waits" ? "Answer" : this.#pageWaits.get(tab)?.isNow ? "Page" : null
    if (waitsFor === work.told && !isEveryTime) return
    work.told = waitsFor
    this.#deps.reports.standing({ projectId: work.projectId, runId: work.runId }, standing.program, waitsFor)
  }

  /** The product hears nothing of an agent that thinks for long or waits for the member. */
  #everyMinute(): void {
    for (const tab of this.#works.keys()) {
      const does = this.#standings.get(tab)?.does
      if (does === "Works" || does === "Waits") this.#tell(tab, true)
    }
  }

  #lose(tab: string, reason: LostReason, says: string | null = null, worksAgainAt: Date | null = null): void {
    const work = this.workOf(tab)
    if (!work) return
    this.#deps.reports.lost(work, reason, says, worksAgainAt)
    this.#remove(tab)
  }

  #remove(tab: string): void {
    if (this.#take(tab)) this.#deps.changed()
  }

  /** Forgets the work of a tab. Answers false when there was none. What its agent still does in the same turn belongs to what led to the work. */
  #take(tab: string): boolean {
    const work = this.#works.get(tab)
    if (work) {
      clearTimeout(work.rest)
      this.#turns.set(tab, work.sinceMs)
    }
    const had = this.#works.delete(tab)
    if (this.#works.size === 0) {
      clearInterval(this.#minutes)
      this.#minutes = undefined
    }
    return had
  }
}

/** How long an agent may still wait for its project. */
function leftOf({ sinceMs }: PageWait): number {
  return Math.max(0, sinceMs + PAGE_CLOSED_MS - Date.now())
}
