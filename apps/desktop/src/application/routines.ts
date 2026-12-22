import type { Agent, Failure, Result, RoutinePlan, RoutineRequest, RoutinesEvent } from "@workbench/contracts"

import { rowOf, runsHere, type ProductRoutine, type ThisComputer } from "./routine-rows.ts"

interface Account {
  readonly id: string
  readonly name: string
}

/** What a product listed, and to whom. */
export interface RoutineReading {
  readonly account: Account
  readonly routines: readonly ProductRoutine[]
}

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
  list(signal: AbortSignal): Promise<Result<RoutineReading>>
  /** Turns the routine on, on the computer of the choice. */
  setRunner(routine: string, choice: RunnerChoice, account: string, signal: AbortSignal): Promise<Result<ProductRoutine>>
  /** Turns the routine off and takes it off its computer. */
  clearRunner(routine: string, account: string, signal: AbortSignal): Promise<Result<ProductRoutine>>
}

/** Keeps what the products listed last, so that the page has its rows while nobody is signed in. */
export interface RoutineBook {
  read(): Promise<ReadonlyMap<string, RoutineReading>>
  write(source: string, kept: RoutineReading): Promise<void>
}

interface RoutinesDependencies {
  readonly computer: ThisComputer
  readonly sources: readonly RunnerSource[]
  readonly book: RoutineBook
  /** The agent that the member uses. */
  readonly agent: () => Agent
  /** The account that an agent works on. Nothing comes back when it isn't known. */
  readonly agentAccount: (agent: Agent, signal: AbortSignal) => Promise<string | undefined>
  /** Opens a page of a product on its tab. */
  readonly openPage: (product: string, address: string) => Promise<Result<unknown>>
  /** Another routine runs here than before, or one less. */
  readonly changed: () => void
  readonly publish: (event: RoutinesEvent) => void
  readonly failed: (step: "keeping" | "listing" | "changing", error: unknown) => void
}

/** What is known of one source. */
interface Known {
  readonly source: RunnerSource
  reading: Promise<void> | undefined
  /** One change at a time, so that two for the same computer don't meet in the product. */
  changing: Promise<unknown>
  /** Rises with every change. A list that was asked for before it is out of date. */
  changes: number
  kept: RoutineReading | undefined
  problem: Failure | undefined
}

const FAILED: Failure = { code: "uncertain", reason: "Something in Workbench went wrong.", recovery: "retry" }
const GONE: Failure = { code: "stale", reason: "This routine isn't there any more.", recovery: "retry" }

/** The routines of every product, and which of them run on this computer. The products decide. This only asks them. */
export class Routines {
  readonly #deps: RoutinesDependencies
  readonly #leaving = new AbortController()
  readonly #known: readonly Known[]
  /** The latest rows aren't on the disk. */
  #unsaved = false
  #writing: Promise<void> = Promise.resolve()

  private constructor(deps: RoutinesDependencies, booked: ReadonlyMap<string, RoutineReading>) {
    this.#deps = deps
    this.#known = deps.sources.map(source => ({
      source, reading: undefined, changing: Promise.resolve(), changes: 0, kept: booked.get(source.id), problem: undefined,
    }))
  }

  static async load(deps: RoutinesDependencies): Promise<Routines> {
    return new Routines(deps, await deps.book.read())
  }

  get state(): RoutinesEvent {
    return {
      type: "routines",
      sources: this.#known.map(({ source: { id, product, label }, reading, kept, problem }) =>
        ({ id, product, label, reading: reading !== undefined && (!kept || problem !== undefined), ...(problem && { problem }) })),
      rows: this.#known.flatMap(({ source, kept }) => kept?.routines.map(routine => rowOf(source, routine, this.#deps.computer)) ?? []),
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
      case "turnOff": return this.turnOff(request.id)
      case "openReport": return this.openReport(request.id)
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
    const { computer, agent: usual, agentAccount } = this.#deps
    const found = this.#find(id)
    if (!found) return { ok: false, error: GONE }
    const { known: { source, kept }, routine } = found
    const agent = asked ?? (runsHere(routine, computer) ? routine.runner?.agent : undefined) ?? usual()
    const account = await agentAccount(agent, this.#leaving.signal)
    return { ok: true, value: {
      id, agent, computer: computer.name, product: source.label, account: kept.account.name,
      ...(account !== undefined && { agentAccount: account }),
      paidServices: [...routine.paidServices], reportsTo: routine.reportsTo,
    } }
  }

  turnOn(id: string, agent: Agent): Promise<Result<undefined>> {
    const { id: computerId, name: computerName } = this.#deps.computer
    return this.#change(id, (source, routine, account) =>
      source.setRunner(routine, { computerId, computerName, agent, replaces: null }, account, this.#leaving.signal))
  }

  turnOff(id: string): Promise<Result<undefined>> {
    return this.#change(id, (source, routine, account) => source.clearRunner(routine, account, this.#leaving.signal))
  }

  async openReport(id: string): Promise<Result<undefined>> {
    const found = this.#find(id)
    const address = found?.routine.last?.url
    if (!found || !address) return { ok: false, error: GONE }
    const opened = await this.#deps.openPage(found.known.source.product, address)
    return opened.ok ? { ok: true, value: undefined } : opened
  }

  async dispose(): Promise<void> {
    this.#leaving.abort()
    await Promise.allSettled(this.#known.flatMap(({ reading, changing }) => [reading, changing]))
    await this.#writing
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
    for (;;) {
      const { changes } = known
      const list = await known.source.list(this.#leaving.signal)
      if (changes !== known.changes) continue
      known.problem = list.ok ? undefined : list.error
      if (list.ok) await this.#keep(known, list.value)
      // Rows stay while nobody is signed in or the product doesn't answer. One that refuses them has none for this account.
      else if (list.error.recovery === "review" && known.kept) await this.#keep(known, { ...known.kept, routines: [] })
      return
    }
  }

  async #change(id: string, ask: (source: RunnerSource, routine: string, account: string) => Promise<Result<ProductRoutine>>): Promise<Result<undefined>> {
    const found = this.#find(id)
    if (!found) return { ok: false, error: GONE }
    const { known, routine } = found
    const answer = known.changing.then(() => ask(known.source, routine.id, found.known.kept.account.id))
    known.changing = answer.catch(() => undefined)
    const changed = await answer
    if (!changed.ok) {
      // The row may be older than what the product decided by.
      void this.refresh()
      return changed
    }
    known.changes += 1
    // Meanwhile the list may have been read again.
    const { kept } = known
    if (kept) await this.#keep(known, { ...kept, routines: kept.routines.map(other => other.id === routine.id ? changed.value : other) })
    this.#publish()
    this.#deps.changed()
    return { ok: true, value: undefined }
  }

  #find(id: string): { known: Known & { kept: RoutineReading }, routine: ProductRoutine } | undefined {
    for (const known of this.#known) {
      const { source, kept } = known
      const routine = kept?.routines.find(candidate => `${source.id}/${candidate.id}` === id)
      if (kept && routine) return { known: known as Known & { kept: RoutineReading }, routine }
    }
    return undefined
  }

  /** The products stay right when this fails. Only the rows of a signed-out page are older then. */
  async #keep(known: Known, reading: RoutineReading): Promise<void> {
    known.kept = reading
    this.#writing = this.#writing.then(() => this.#deps.book.write(known.source.id, reading)).then(() => { this.#unsaved = false }, (error: unknown) => {
      this.#unsaved = true
      this.#deps.failed("keeping", error)
    })
    await this.#writing
  }

  #publish(): void {
    this.#deps.publish(this.state)
  }
}
