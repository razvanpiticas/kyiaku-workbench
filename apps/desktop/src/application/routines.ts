import type { Agent, Failure, Result, RoutineNeed, RoutinePlan, RoutineRequest, RoutinesEvent } from "@workbench/contracts"

import { isLost, type ProductAnswer } from "./product-answer.ts"
import { isDutyOf, relisted, type BookedRoutines, type RoutineBook, type RoutineReading } from "./routine-book.ts"
import { rowOf, runsHere, type ProductRoutine, type ThisComputer } from "./routine-rows.ts"
import type { RoutineRunner } from "./routine-runner.ts"

export interface RunnerChoice {
  readonly computerId: string
  readonly computerName: string
  readonly agent: Agent
  /** The computer the member agreed to take it from. */
  readonly replaces: string | null
}

/** One service of a product that has routines. A change is refused once another account than the given one is signed in there. */
export interface RunnerSource {
  readonly id: string
  readonly product: string
  readonly label: string
  list(signal: AbortSignal): Promise<ProductAnswer<RoutineReading>>
  /** Turns the routine on, on the computer of the choice. */
  setRunner(routine: string, choice: RunnerChoice, account: string, signal: AbortSignal): Promise<ProductAnswer<ProductRoutine>>
  /** Turns the routine off and takes it off its computer. */
  clearRunner(routine: string, account: string, signal: AbortSignal): Promise<ProductAnswer<ProductRoutine>>
}

/** An agent as a routine would find it here. */
export interface AgentStanding {
  /** The account that it works on. Missing when it isn't known. */
  readonly account?: string
  /** What keeps it from working without anybody there. */
  readonly need?: RoutineNeed
}

/** What a product's plugin added to this computer's own scheduler. A routine that Workbench runs here needs it no more. */
export interface PluginEntries {
  isThere(product: string, routine: string): Promise<boolean>
  /** Answers with what kept it from being removed. */
  remove(product: string, routine: string): Promise<string | undefined>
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
  readonly runner: Pick<RoutineRunner, "runNow" | "stop">
  /** Background routines are off on this computer. */
  readonly isPaused: () => boolean
  /** Opens a page of a product on its tab. */
  readonly openPage: (product: string, address: string) => Promise<Result<unknown>>
  /** Another routine runs here than before, or one less. */
  readonly changed: () => void
  readonly publish: (event: RoutinesEvent) => void
  readonly failed: (step: "keeping" | "listing" | "changing" | "clearing", error: unknown) => void
}

/** What goes on with one source. What it said is in the book. */
interface Known {
  readonly source: RunnerSource
  reading: Promise<void> | undefined
  /** One change at a time, so that two for the same computer don't meet in the product. */
  changing: Promise<unknown>
  /** Rises with every change. A list that was asked for before it is out of date. */
  changes: number
  problem: Failure | undefined
}

interface Found {
  readonly known: Known
  readonly kept: BookedRoutines
  readonly routine: ProductRoutine
}

const FAILED: Failure = { code: "uncertain", reason: "Something in Workbench went wrong.", recovery: "retry" }
const GONE: Failure = { code: "stale", reason: "This routine isn't there any more.", recovery: "retry" }
const PAUSED: Failure = { code: "unsupported", reason: "Background routines are off.", recovery: "review" }
/** How long a product that lost its answer to a move is asked who runs the routine now. */
const ASK_AGAIN_MS = 5000

/** The routines of every product, and which of them run on this computer. The products decide. This only asks them. */
export class Routines {
  readonly #deps: RoutinesDependencies
  readonly #leaving = new AbortController()
  readonly #known: readonly Known[]
  /** Why a plugin's old entry is still there, by the routine's row. */
  readonly #left = new Map<string, string>()
  /** The latest rows aren't on the disk. */
  #unsaved = false
  #writing: Promise<void> = Promise.resolve()

  constructor(deps: RoutinesDependencies) {
    this.#deps = deps
    this.#known = deps.sources.map(source => ({ source, reading: undefined, changing: Promise.resolve(), changes: 0, problem: undefined }))
  }

  get state(): RoutinesEvent {
    const { computer, isPaused, book } = this.#deps
    const booked = book.read()
    return {
      type: "routines",
      sources: this.#known.map(({ source: { id, product, label }, reading, problem }) =>
        ({ id, product, label, reading: reading !== undefined && (!booked.has(id) || problem !== undefined), ...(problem && { problem }) })),
      rows: this.#known.flatMap(({ source, problem }) => {
        const kept = booked.get(source.id)
        const signedIn = problem?.recovery === "signIn" ? undefined : kept?.account.id
        return kept?.routines.map(routine => rowOf(source, routine, {
          computer, isPaused: isPaused(),
          missedSignIn: routine.runner?.account.id !== signedIn && kept.notStarted.some(({ routineId }) => routineId === routine.id),
          leftEntry: this.#left.get(`${source.id}/${routine.id}`),
        })) ?? []
      }),
      unsaved: this.#unsaved,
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

  /** Asks every product at once, so a slow one holds no other up. One that is being asked isn't asked twice. */
  async refresh(): Promise<void> {
    const readings = this.#known.map(known => this.#read(known))
    this.#publish()
    await Promise.all(readings)
  }

  /** What the member reads before the routine runs here. Nothing changes. */
  async plan(id: string, asked?: Agent): Promise<Result<RoutinePlan>> {
    const { computer, agent: usual, standing, isPaused } = this.#deps
    const found = this.#find(id)
    if (!found) return { ok: false, error: GONE }
    const { known: { source, problem }, kept, routine } = found
    const isHere = runsHere(routine, computer)
    const agent = asked ?? (isHere ? routine.runner?.agent : undefined) ?? usual()
    const [{ account, need }, pluginEntry] = await Promise.all([standing(agent, this.#leaving.signal), this.#hasEntry(found)])
    return { ok: true, value: {
      id, agent, computer: computer.name, product: source.label, account: kept.account.name,
      ...(account !== undefined && { agentAccount: account }),
      paidServices: [...routine.paidServices], reportsTo: routine.reportsTo,
      ...(routine.isOn && routine.runner && !isHere && { runsOn: { id: routine.runner.computerId, name: routine.runner.computerName } }),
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
    const before = this.#find(id)
    const moved = await this.#choose(id, agent, from)
    if (!isLost(moved)) return moved
    const known = this.#find(id)?.known
    if (known) await Promise.race([this.#read(known), new Promise(resolve => setTimeout(resolve, ASK_AGAIN_MS))])
    const routine = this.#find(id)?.routine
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
    const found = this.#find(id)
    if (!found) return { ok: false, error: GONE }
    await this.#clear(found)
    return { ok: true, value: undefined }
  }

  /**
   * Runs it here once, with the agent it has here or else the member's usual one. Background routines may be off: this
   * program stays until it ended.
   */
  async runNow(id: string): Promise<Result<RoutinePlan | undefined>> {
    const plan = await this.plan(id)
    if (!plan.ok) return plan
    const needs = plan.value.needs.filter(({ kind }) => kind !== "background")
    if (needs.length > 0) return { ok: true, value: { ...plan.value, needs } }
    const found = this.#find(id)
    if (!found) return { ok: false, error: GONE }
    const { known, kept: { account }, routine: { id: routineId, projectId, name } } = found
    return this.#follow(known, await this.#deps.runner.runNow({ source: known.source.id, routineId, projectId, name, agent: plan.value.agent, account: account.id }))
  }

  async stop(id: string): Promise<Result<undefined>> {
    const found = this.#find(id)
    if (!found) return { ok: false, error: GONE }
    const { known, routine } = found
    return this.#follow(known, await this.#deps.runner.stop(known.source.id, routine.id))
  }

  async dispose(): Promise<void> {
    this.#leaving.abort()
    await Promise.allSettled(this.#known.flatMap(({ reading, changing }) => [reading, changing]))
    await this.#writing
  }

  /** Resolves once the row says what the runner did. A list that was asked for before it is out of date. */
  async #follow(known: Known, done: Result<undefined>): Promise<Result<undefined>> {
    known.changes += 1
    const reading = this.refresh()
    if (done.ok) await reading
    return done
  }

  async #open(id: string, addressOf: (routine: ProductRoutine) => string | null | undefined): Promise<Result<undefined>> {
    const found = this.#find(id)
    const address = found && addressOf(found.routine)
    if (!found || !address) return { ok: false, error: GONE }
    const opened = await this.#deps.openPage(found.known.source.product, address)
    return opened.ok ? { ok: true, value: undefined } : opened
  }

  /** Runs the routine here. Somebody who was faster gets a plan of their own, so that the member can decide anew. */
  async #choose(id: string, agent: Agent, replaces: string | null): Promise<Result<RoutinePlan | undefined>> {
    const { computer: { id: computerId, name: computerName }, isPaused } = this.#deps
    if (isPaused()) return { ok: false, error: PAUSED }
    const before = this.#find(id)
    const chosen = await this.#change(id, (source, routine, account) => source.setRunner(routine, { computerId, computerName, agent, replaces }, account, this.#leaving.signal))
    if (chosen.ok) {
      if (before) await this.#clear(before)
      return { ok: true, value: undefined }
    }
    if (chosen.refusal !== "RunsElsewhere") return { ok: false, error: chosen.error }
    await this.refresh()
    return this.plan(id, agent)
  }

  /** Whether the plugin has an entry for it here. Where the scheduler doesn't say, the computer that runs it tells. */
  async #hasEntry({ known: { source }, routine }: Found): Promise<boolean> {
    try {
      return await this.#deps.entries.isThere(source.product, routine.id)
    } catch (error) {
      this.#deps.failed("clearing", error)
      const { runner } = routine
      return this.#left.has(`${source.id}/${routine.id}`) || runner?.kind === "Plugin" && runner.computerName === this.#deps.computer.name
    }
  }

  /**
   * Removes the plugin's entry of a routine that Workbench runs here from now on. The product refuses whatever it still
   * starts, so one that stays is only said.
   */
  async #clear(before: Found): Promise<void> {
    const { known: { source }, routine } = before
    const row = `${source.id}/${routine.id}`
    if (!await this.#hasEntry(before)) this.#left.delete(row)
    else {
      const reason = await this.#deps.entries.remove(source.product, routine.id).catch((error: unknown) => {
        this.#deps.failed("clearing", error)
        return "this computer's scheduler didn't answer"
      })
      if (reason === undefined) this.#left.delete(row)
      else this.#left.set(row, reason)
    }
    this.#publish()
  }

  #read(known: Known): Promise<void> {
    known.reading ??= this.#list(known)
      .catch((error: unknown) => { if (!this.#leaving.signal.aborted) this.#deps.failed("listing", error) })
      .finally(() => {
        known.reading = undefined
        this.#publish()
      })
    return known.reading
  }

  async #list(known: Known): Promise<void> {
    const { source } = known
    for (;;) {
      const { changes } = known
      const list = await source.list(this.#leaving.signal)
      if (changes !== known.changes) continue
      known.problem = list.ok ? undefined : list.error
      const kept = this.#deps.book.read().get(source.id)
      if (list.ok) await this.#keep(source, relisted(kept, list.value, this.#deps.computer))
      // Rows stay while nobody is signed in or the product doesn't answer. One that refuses them has none for this account.
      else if (kept && list.error.recovery === "review") await this.#keep(source, relisted(kept, { account: list.denied ?? kept.account, routines: [] }, this.#deps.computer))
      return
    }
  }

  async #change(id: string, ask: (source: RunnerSource, routine: string, account: string) => Promise<ProductAnswer<ProductRoutine>>): Promise<ProductAnswer<undefined>> {
    const found = this.#find(id)
    if (!found) return { ok: false, error: GONE }
    const { known, known: { source }, routine } = found
    const answer = known.changing.then(() => ask(source, routine.id, found.kept.account.id))
    known.changing = answer.catch(() => undefined)
    const changed = await answer
    if (!changed.ok) {
      // The row may be older than what the product decided by.
      void this.refresh()
      return changed
    }
    known.changes += 1
    // Meanwhile the list may have been read again.
    const kept = this.#deps.book.read().get(source.id)
    if (kept) await this.#keep(source, relisted(kept, { ...kept, routines: kept.routines.map(other => other.id === routine.id ? changed.value : other) }, this.#deps.computer))
    this.#publish()
    this.#deps.changed()
    return { ok: true, value: undefined }
  }

  #find(id: string): Found | undefined {
    const booked = this.#deps.book.read()
    for (const known of this.#known) {
      const kept = booked.get(known.source.id)
      const routine = kept?.routines.find(candidate => `${known.source.id}/${candidate.id}` === id)
      if (kept && routine) return { known, kept, routine }
    }
    return undefined
  }

  /** The products stay right when this fails. Only the rows of a signed-out page are older then. */
  async #keep(source: RunnerSource, kept: BookedRoutines): Promise<void> {
    this.#writing = this.#deps.book.write(source.id, kept).then(() => { this.#unsaved = false }, (error: unknown) => {
      this.#unsaved = true
      this.#deps.failed("keeping", error)
    })
    await this.#writing
  }

  #publish(): void {
    this.#deps.publish(this.state)
  }
}
