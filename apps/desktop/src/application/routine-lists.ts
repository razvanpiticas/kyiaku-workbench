import type { Agent, Failure } from "@workbench/contracts"

import type { ProductAnswer } from "./product-answer.ts"
import { relisted, type BookedRoutines, type RoutineBook, type RoutineReading } from "./routine-book.ts"
import { runsHere, type ProductRoutine, type ThisComputer } from "./routine-rows.ts"

export interface RunnerChoice {
  readonly computerId: string
  readonly computerName: string
  readonly agent: Agent
  /** The computer the member agreed to take it from. */
  readonly replaces: string | null
}

/** One service of a product that has routines. A change is refused once the given account isn't signed in there any more. */
export interface RunnerSource {
  readonly id: string
  readonly product: string
  readonly label: string
  /** What the product calls the thing that a routine belongs to. */
  readonly routinesPer: string
  /** Only the product's administrators have it. Whoever isn't one reads nothing about it, not even that it was refused. */
  readonly adminOnly: boolean
  /** Without an account it is the one that the product's site works as. */
  list(signal: AbortSignal, account?: string): Promise<ProductAnswer<RoutineReading>>
  /** Turns the routine on, on the computer of the choice. */
  setRunner(routine: string, choice: RunnerChoice, account: string, signal: AbortSignal): Promise<ProductAnswer<ProductRoutine>>
  /** Turns the routine off and takes it off its computer. */
  clearRunner(routine: string, account: string, signal: AbortSignal): Promise<ProductAnswer<ProductRoutine>>
}

/** What goes on with one source. What it said is in the book. */
export interface Known {
  readonly source: RunnerSource
  reading: Promise<void> | undefined
  /** One change at a time, so that two for the same computer don't meet in the product. */
  changing: Promise<unknown>
  /** Rises with every change. A list that was asked for before it is out of date. */
  changes: number
  problem: Failure | undefined
}

export interface Found {
  readonly known: Known
  readonly kept: BookedRoutines
  readonly routine: ProductRoutine
}

interface RoutineListsDependencies {
  readonly computer: ThisComputer
  readonly sources: readonly RunnerSource[]
  readonly book: RoutineBook
  /** Ends every request once Workbench leaves. */
  readonly signal: AbortSignal
  /** The rows, or how reading them goes, are others than before. */
  readonly published: () => void
  readonly failed: (step: "keeping" | "listing", error: unknown) => void
}

export const GONE: Failure = { code: "stale", reason: "This routine isn't there any more.", recovery: "retry" }

/** The routines as the products list them. It keeps the latest list of each in the book, whatever changes meanwhile. */
export class RoutineLists {
  readonly #deps: RoutineListsDependencies
  readonly all: readonly Known[]
  /** The latest rows aren't on the disk. */
  #unsaved = false
  #writing: Promise<void> = Promise.resolve()

  constructor(deps: RoutineListsDependencies) {
    this.#deps = deps
    this.all = deps.sources.map(source => ({ source, reading: undefined, changing: Promise.resolve(), changes: 0, problem: undefined }))
  }

  get unsaved(): boolean {
    return this.#unsaved
  }

  /** Asks every product at once, so a slow one holds no other up. */
  async refresh(): Promise<void> {
    const readings = this.all.map(known => this.read(known))
    this.#deps.published()
    await Promise.all(readings)
  }

  /** Something changed at the source, so a list that was asked for before it is out of date. */
  outdate(known: Known): void {
    known.changes += 1
  }

  /** Resolves once nothing is asked or written any more. */
  async settled(): Promise<void> {
    await Promise.allSettled(this.all.flatMap(({ reading, changing }) => [reading, changing]))
    await this.#writing
  }

  /** One that is being asked isn't asked twice. */
  read(known: Known): Promise<void> {
    known.reading ??= this.#list(known)
      .catch((error: unknown) => { if (!this.#deps.signal.aborted) this.#deps.failed("listing", error) })
      .finally(() => {
        known.reading = undefined
        this.#deps.published()
      })
    return known.reading
  }

  async #list(known: Known): Promise<void> {
    const { source } = known
    for (;;) {
      const { changes } = known
      const list = await this.#ask(source)
      if (changes !== known.changes) continue
      known.problem = list.ok ? undefined : list.error
      const kept = this.#deps.book.read().get(source.id)
      if (list.ok) await this.#keep(source, relisted(kept, list.value, this.#deps.computer))
      // Rows stay while nobody is signed in or the product doesn't answer. One that refuses them has none for this account.
      else if (kept && list.error.recovery === "review") await this.#keep(source, relisted(kept, { account: list.denied ?? kept.account, routines: [] }, this.#deps.computer))
      return
    }
  }

  /**
   * The list as the account on the product's site. When the product has none for that one, it is the list of an account
   * whose routines run here and that the site still keeps signed in, so the member sees what goes on and can stop it.
   */
  async #ask(source: RunnerSource): Promise<ProductAnswer<RoutineReading>> {
    const { book, computer, signal } = this.#deps
    const own = await source.list(signal)
    if (own.ok || own.denied === undefined) return own
    const accounts = new Set(book.read().get(source.id)?.routines.flatMap(routine => runsHere(routine, computer) && routine.runner ? [routine.runner.account.id] : []))
    accounts.delete(own.denied.id)
    for (const account of accounts) {
      const list = await source.list(signal, account)
      if (list.ok) return list
    }
    return own
  }

  /** Asks the product for a change of the routine, and keeps the row that it answers. */
  async change(id: string, ask: (source: RunnerSource, routine: string, account: string) => Promise<ProductAnswer<ProductRoutine>>): Promise<ProductAnswer<undefined>> {
    const found = this.find(id)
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
    this.outdate(known)
    // Meanwhile the list may have been read again.
    const kept = this.#deps.book.read().get(source.id)
    if (kept) await this.#keep(source, relisted(kept, { ...kept, routines: kept.routines.map(other => other.id === routine.id ? changed.value : other) }, this.#deps.computer))
    this.#deps.published()
    return { ok: true, value: undefined }
  }

  find(id: string): Found | undefined {
    const booked = this.#deps.book.read()
    for (const known of this.all) {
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
}
