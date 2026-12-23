import type { Agent, Failure, Result } from "@workbench/contracts"

import type { ProductAnswer } from "./product-answer.ts"
import type { ClaimedStart, ClaimedWork, RoutineJobs, StartHolder } from "./routine-jobs.ts"

/** What the member wants done at once, whatever its schedule says. */
export interface RunNow {
  readonly source: StartHolder
  readonly routineId: string
  /** What it works on, one after another: its own project, every one that it covers, or null when it belongs to none. */
  readonly projectIds: readonly (string | null)[]
  readonly name: string
  readonly agent: Agent
  /** The account that they are signed in with there. */
  readonly account: string
}

/** Asks the product for a start on one project. */
type ClaimNow = (projectId: string | null) => Promise<{ readonly key: string, readonly answer: ProductAnswer<ClaimedStart> }>

/** A Run now, from its first claim until its last agent is gone. */
interface Round extends RunNow {
  readonly claim: ClaimNow
  /** The projects that it still has to reach. */
  left: readonly (string | null)[]
  /** The product gave a start of it. */
  hasBegun: boolean
  /** Nothing more of it starts. */
  isStopped: boolean
  over: Promise<void>
}

interface RoutinesNowDependencies {
  readonly jobs: RoutineJobs
  /** An agent was given its start. */
  readonly began: () => void
  /** Nothing of a Run now is left. */
  readonly over: () => void
  readonly failed: (error: unknown) => void
}

export const GONE: Failure = { code: "stale", reason: "This routine isn't running on this computer any more.", recovery: "retry" }

/** What the member runs now. One for several projects works on them one after another, each with a start of its own. */
export class RoutinesNow {
  readonly #deps: RoutinesNowDependencies
  readonly #rounds = new Set<Round>()

  constructor(deps: RoutinesNowDependencies) {
    this.#deps = deps
  }

  get isBusy(): boolean {
    return this.#rounds.size > 0
  }

  /** True from the first start of a Run now until its last is over, also between two projects. */
  isAtWork(source: string, routineId: string): boolean {
    return this.#of(source, routineId).some(({ hasBegun }) => hasBegun)
  }

  /** Resolves once the product gave the first start, or refused them all. */
  async run(asked: RunNow, claim: ClaimNow): Promise<Result<undefined>> {
    const round: Round = { ...asked, claim, left: asked.projectIds, hasBegun: false, isStopped: false, over: Promise.resolve() }
    this.#rounds.add(round)
    let first: Result<Promise<void>> | undefined
    try {
      first = await this.#startNext(round)
    } finally {
      if (first?.ok) round.over = this.#goOn(round, first.value).finally(() => this.#end(round))
      else this.#end(round)
    }
    return first.ok ? { ok: true, value: undefined } : first
  }

  /** Ends the agent of a routine, and with it the projects that a Run now has yet to reach. Nothing comes back when it isn't at work here. */
  async stop(source: string, routineId: string): Promise<boolean> {
    const rounds = this.#of(source, routineId)
    for (const round of rounds) round.isStopped = true
    const wasHere = await this.#deps.jobs.stop(source, routineId)
    await Promise.all(rounds.map(({ over }) => over))
    return wasHere || rounds.length > 0
  }

  /** Workbench ends, and with it whatever comes next. */
  leave(): void {
    for (const round of this.#rounds) round.isStopped = true
  }

  #of(source: string, routineId: string): Round[] {
    return [...this.#rounds].filter(round => round.source.id === source && round.routineId === routineId)
  }

  #end(round: Round): void {
    this.#rounds.delete(round)
    this.#deps.over()
  }

  /** Starts on the first project left that the product gives. The value resolves once that one is over. */
  async #startNext(round: Round): Promise<Result<Promise<void>>> {
    const { source, account, routineId, name, agent, claim } = round
    const { jobs, began, failed } = this.#deps
    let refused: Failure | undefined
    while (round.left.length > 0 && !round.isStopped) {
      const [projectId = null, ...left] = round.left
      round.left = left
      const { key, answer } = await claim(projectId)
      if (!answer.ok) {
        refused ??= answer.error
        // A project that is refused shows on its own page what is in the way. One that nobody answered for shows nothing.
        if (answer.refusal === undefined) failed(new Error(answer.error.reason))
        continue
      }
      const work: ClaimedWork = { source, account, routineId, projectId, name, agent, key, start: answer.value, isByHand: true }
      if (round.isStopped) {
        await jobs.cancel(work)
        break
      }
      const over = jobs.begin(work)
      round.hasBegun = true
      began()
      return { ok: true, value: over }
    }
    return { ok: false, error: refused ?? GONE }
  }

  /** The other projects, each after the one before it. */
  async #goOn(round: Round, first: Promise<void>): Promise<void> {
    await first
    try {
      for (let next = await this.#startNext(round); next.ok; next = await this.#startNext(round)) await next.value
    } catch (error) {
      if (!round.isStopped) this.#deps.failed(error)
    }
  }
}
