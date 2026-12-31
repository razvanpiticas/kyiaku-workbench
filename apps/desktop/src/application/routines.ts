import type { Agent, Failure, Result, RoutineNeed, RoutinePlan, RoutineRequest, RoutinesEvent } from "@workbench/contracts"

import { isOnPluginHere, OldEntries, type PluginEntries } from "./old-entries.ts"
import { isLost, type ProductAnswer } from "./product-answer.ts"
import { isDutyOf, type RoutineBook } from "./routine-book.ts"
import { GONE, RoutineLists, type Found, type Known, type RunnerSource } from "./routine-lists.ts"
import { rowOf, runsHere, type ProductRoutine, type ThisComputer } from "./routine-rows.ts"
import type { RoutineRunner } from "./routine-runner.ts"

/** An agent as a routine would find it here. */
export interface AgentStanding {
  /** The account that it works on. Missing when it isn't known. */
  readonly account?: string
  /** What keeps it from working without anybody there. */
  readonly need?: RoutineNeed
}

interface RoutinesDependencies {
  readonly computer: ThisComputer
  readonly sources: readonly RunnerSource[]
  readonly book: RoutineBook
  readonly entries: PluginEntries
  /** The agent that the member uses. */
  readonly agent: () => Agent
  readonly standing: (agent: Agent, signal: AbortSignal) => Promise<AgentStanding>
  /** The agents at work here. */
  readonly runner: Pick<RoutineRunner, "runNow" | "stop" | "isAtWork" | "waitsFor">
  /** Background routines are off on this computer. */
  readonly isPaused: () => boolean
  /** Opens a page of a product on its tab. */
  readonly openPage: (product: string, address: string) => Promise<Result<unknown>>
  /** Another routine runs here than before, or one less. */
  readonly changed: () => void
  readonly publish: (event: RoutinesEvent) => void
  readonly failed: (step: "keeping" | "listing" | "changing" | "clearing", error: unknown) => void
}

const FAILED: Failure = { code: "uncertain", reason: "Something in Workbench went wrong.", recovery: "retry" }
const NO_PROJECTS: Failure = { code: "unsupported", reason: "No projects to scan.", recovery: "review" }
const PAUSED: Failure = { code: "unsupported", reason: "Background routines are off.", recovery: "review" }
/** How long a product that lost its answer to a move is asked who runs the routine now. */
const ASK_AGAIN_MS = 5000

/** The routines of every product, and which of them run on this computer. The products decide. This only asks them. */
export class Routines {
  readonly #deps: RoutinesDependencies
  readonly #leaving = new AbortController()
  readonly #lists: RoutineLists
  readonly #entries: OldEntries

  constructor(deps: RoutinesDependencies) {
    this.#deps = deps
    const { computer, sources, book, entries, failed } = deps
    this.#lists = new RoutineLists({ computer, sources, book, failed, signal: this.#leaving.signal, published: () => this.#publish() })
    this.#entries = new OldEntries({ computer, entries, failed })
  }

  get state(): RoutinesEvent {
    const { computer, isPaused, book, runner } = this.#deps
    const booked = book.read()
    // One that runs here as an administrator stays in the book while that account is signed out, and is shown to nobody else.
    const shown = this.#lists.all.filter(({ source, problem }) => !source.adminOnly || (problem?.recovery !== "review" && (booked.get(source.id)?.routines.length ?? 0) > 0))
    return {
      type: "routines",
      sources: shown.map(({ source: { id, product, label, routinesPer }, reading, problem }) =>
        ({ id, product, label, routinesPer, reading: reading !== undefined && (!booked.has(id) || problem !== undefined), ...(problem && { problem }) })),
      rows: shown.flatMap(({ source, problem }) => {
        const kept = booked.get(source.id)
        const signedIn = problem?.recovery === "signIn" ? undefined : kept?.account.id
        return kept?.routines.map(routine => rowOf(source, routine, {
          computer, isPaused: isPaused(), isAtWork: runner.isAtWork(source.id, routine.id),
          missedSignIn: routine.runner?.account.id !== signedIn && kept.notStarted.some(({ routineId }) => routineId === routine.id),
          leftEntry: this.#entries.reasonOf(`${source.id}/${routine.id}`),
          waitsFor: runner.waitsFor(source.id, routine.id),
        })) ?? []
      }),
      unsaved: this.#lists.unsaved,
    }
  }

  /** The page always hears how its request ended, also when something failed that nobody expected. */
  async run(request: RoutineRequest): Promise<Result<RoutinePlan | undefined>> {
    try {
      return await this.#answer(request)
    } catch (error) {
      this.#deps.failed("changing", error)
      return { ok: false, error: FAILED }
    }
  }

  async #answer(request: RoutineRequest): Promise<Result<RoutinePlan | undefined>> {
    switch (request.action) {
      case "refresh":
        await this.refresh()
        return { ok: true, value: undefined }
      case "plan": return this.plan(request.id, request.agent)
      case "turnOn": return this.turnOn(request.id, request.agent)
      case "move": return this.move(request.id, request.agent, request.from)
      case "turnOff": return this.turnOff(request.id)
      case "runNow": return this.runNow(request.id)
      case "stop": return this.stop(request.id)
      case "openReport": return this.#open(request.id, ({ last }) => last?.url)
      case "openQuestion": return this.#open(request.id, ({ current }) => current?.state === "WaitingForYou" ? current.url : undefined)
      case "removeEntry": return this.removeEntry(request.id)
    }
  }

  /** Asks every product at once. */
  refresh(): Promise<void> {
    return this.#lists.refresh()
  }

  /** What the member reads before the routine runs here. Nothing changes. */
  async plan(id: string, asked?: Agent): Promise<Result<RoutinePlan>> {
    const { computer, agent: usual, standing, isPaused } = this.#deps
    const found = this.#lists.find(id)
    if (!found) return { ok: false, error: GONE }
    const { known: { source, problem }, kept, routine } = found
    const isHere = runsHere(routine, computer)
    const agent = asked ?? (isHere ? routine.runner?.agent : undefined) ?? usual()
    const [{ account, need }, pluginEntry] = await Promise.all([standing(agent, this.#leaving.signal), this.#entries.isThere({ source, routine })])
    return { ok: true, value: {
      id, agent, computer: computer.name, product: source.label, account: kept.account.name,
      ...(account !== undefined && { agentAccount: account }),
      paidServices: [...routine.paidServices], reportsTo: routine.reportsTo,
      ...(routine.isOn && routine.runner && !isHere && { runsOn: { id: routine.runner.computerId, name: routine.runner.computerName, isPluginHere: isOnPluginHere(routine, computer) } }),
      pluginEntry,
      needs: [
        ...isPaused() ? [{ kind: "background" } as const] : [],
        ...need ? [need] : [],
        ...problem?.recovery === "signIn" ? [{ kind: "signIn", product: source.product, label: source.label } as const] : [],
      ],
    } }
  }

  turnOn(id: string, agent: Agent): Promise<Result<RoutinePlan | undefined>> {
    return this.#choose(id, agent, null)
  }

  /** Until the product says so, the other computer runs it. An answer that got lost is looked for in the list. */
  async move(id: string, agent: Agent, from: string): Promise<Result<RoutinePlan | undefined>> {
    const before = this.#lists.find(id)
    const moved = await this.#choose(id, agent, from)
    if (!isLost(moved)) return moved
    const known = this.#lists.find(id)?.known
    if (known) await Promise.race([this.#lists.read(known), new Promise(resolve => setTimeout(resolve, ASK_AGAIN_MS))])
    const routine = this.#lists.find(id)?.routine
    if (!before || !routine || !isDutyOf(routine, this.#deps.computer)) return moved
    await this.#clear(before)
    this.#deps.changed()
    return { ok: true, value: undefined }
  }

  async turnOff(id: string): Promise<Result<undefined>> {
    const changed = await this.#change(id, (source, routine, account) => source.clearRunner(routine, account, this.#leaving.signal))
    return changed.ok ? { ok: true, value: undefined } : { ok: false, error: changed.error }
  }

  /** Tries once more to remove the plugin's old entry. The row says how it went. */
  async removeEntry(id: string): Promise<Result<undefined>> {
    const found = this.#lists.find(id)
    if (!found) return { ok: false, error: GONE }
    await this.#clear(found)
    return { ok: true, value: undefined }
  }

  /**
   * Runs it here once, with the agent it has here or else the member's usual one, and one for all projects once on each.
   * Background routines may be off: this program stays until it ended.
   */
  async runNow(id: string): Promise<Result<RoutinePlan | undefined>> {
    if (this.#lists.find(id)?.routine.hasNoProjects) return { ok: false, error: NO_PROJECTS }
    const plan = await this.plan(id)
    if (!plan.ok) return plan
    const needs = plan.value.needs.filter(({ kind }) => kind !== "background")
    if (needs.length > 0) return { ok: true, value: { ...plan.value, needs } }
    const found = this.#lists.find(id)
    if (!found) return { ok: false, error: GONE }
    const { known, kept: { account }, routine: { id: routineId, projectId, projects, name } } = found
    const projectIds = projects?.map(project => project.id) ?? [projectId]
    return this.#follow(known, await this.#deps.runner.runNow({ source: known.source.id, routineId, projectIds, name, agent: plan.value.agent, account: account.id }))
  }

  async stop(id: string): Promise<Result<undefined>> {
    const found = this.#lists.find(id)
    if (!found) return { ok: false, error: GONE }
    const { known, routine } = found
    return this.#follow(known, await this.#deps.runner.stop(known.source.id, routine.id))
  }

  async dispose(): Promise<void> {
    this.#leaving.abort()
    await this.#lists.settled()
  }

  /** Resolves once the row says what the runner did. A list that was asked for before it is out of date. */
  async #follow(known: Known, done: Result<undefined>): Promise<Result<undefined>> {
    this.#lists.outdate(known)
    const reading = this.refresh()
    if (done.ok) await reading
    return done
  }

  async #open(id: string, addressOf: (routine: ProductRoutine) => string | null | undefined): Promise<Result<undefined>> {
    const found = this.#lists.find(id)
    const address = found && addressOf(found.routine)
    if (!found || !address) return { ok: false, error: GONE }
    const opened = await this.#deps.openPage(found.known.source.product, address)
    return opened.ok ? { ok: true, value: undefined } : opened
  }

  /** Runs the routine here. Somebody who was faster gets a plan of their own, so that the member can decide anew. */
  async #choose(id: string, agent: Agent, replaces: string | null): Promise<Result<RoutinePlan | undefined>> {
    const { computer: { id: computerId, name: computerName }, isPaused } = this.#deps
    if (isPaused()) return { ok: false, error: PAUSED }
    const before = this.#lists.find(id)
    const chosen = await this.#change(id, (source, routine, account) => source.setRunner(routine, { computerId, computerName, agent, replaces }, account, this.#leaving.signal))
    if (chosen.ok) {
      if (before) await this.#clear(before)
      return { ok: true, value: undefined }
    }
    if (chosen.refusal !== "RunsElsewhere") return { ok: false, error: chosen.error }
    await this.refresh()
    return this.plan(id, agent)
  }

  /** Asks the product for a change, and tells whoever starts routines here. */
  async #change(id: string, ask: Parameters<RoutineLists["change"]>[1]): Promise<ProductAnswer<undefined>> {
    const changed = await this.#lists.change(id, ask)
    if (changed.ok) this.#deps.changed()
    return changed
  }

  async #clear({ known: { source }, routine }: Found): Promise<void> {
    await this.#entries.clear({ source, routine })
    this.#publish()
  }

  #publish(): void {
    this.#deps.publish(this.state)
  }
}
