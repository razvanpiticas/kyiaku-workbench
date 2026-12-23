import type { Agent, Failure, Result } from "@workbench/contracts"

import { CONTACT_MS, nextContact } from "../domain/wake.ts"
import { isLost, type ProductAnswer } from "./product-answer.ts"
import type { RoutineBook } from "./routine-book.ts"
import { RoutineContacts, type Due, type StartClaim, type StartSource } from "./routine-contacts.ts"
import { RoutineJobs, type ClaimedStart, type RoutineAgents } from "./routine-jobs.ts"
import type { ThisComputer } from "./routine-rows.ts"
import type { RoutineWork, WakePlan } from "./routine-work.ts"

/** What the member wants done at once, whatever its schedule says. */
export interface RunNow {
  readonly source: string
  readonly routineId: string
  readonly projectId: string | null
  readonly name: string
  readonly agent: Agent
  /** The account that they are signed in with there. */
  readonly account: string
}

interface RunnerDependencies {
  readonly computer: ThisComputer
  /** This Workbench's own. */
  readonly version: string
  readonly sources: readonly StartSource[]
  readonly book: RoutineBook
  readonly agents: RoutineAgents
  readonly wake: WakePlan
  /** Background routines are off on this computer. */
  readonly isPaused: () => boolean
  readonly now: () => Date
  readonly failed: (step: "checking" | "keeping" | "running", error: unknown) => void
}

/** What stands in the way of a start and passes. The product keeps the time, so it is asked for again. */
const PASSING: readonly (string | undefined)[] = ["AgentBusy", "AlreadyRunning"]
/** How long a product that didn't hear that nothing starts here any more waits to be told again. */
const SAY_AGAIN_MS = CONTACT_MS.waiting
const GONE: Failure = { code: "stale", reason: "This routine isn't running on this computer any more.", recovery: "retry" }

/**
 * Runs the routines of this computer. The products say what is due, and hold every start: this asks them in time, and
 * starts one agent after the other. What the member runs now goes beside them. Without a window it goes on the same way.
 */
export class RoutineRunner implements RoutineWork {
  readonly #deps: RunnerDependencies
  readonly #leaving = new AbortController()
  readonly #watchers = new Set<() => void>()
  readonly #jobs: RoutineJobs
  readonly #contacts: RoutineContacts
  /** What the member runs now and no product answered for yet. */
  #claiming = 0
  #checking: Promise<void> | undefined
  #asked = false
  /** What is due and waits for the routine that runs, or for its agent. The earliest comes first. */
  #waiting: readonly Due[] = []
  /** What waited after the last look, and for which start. */
  #line = ""
  #timer: NodeJS.Timeout | undefined
  #changed = Promise.withResolvers<undefined>()

  constructor(deps: RunnerDependencies) {
    this.#deps = deps
    this.#jobs = new RoutineJobs({
      computerName: deps.computer.name, agents: deps.agents,
      failed: error => deps.failed("running", error),
      began: () => this.#tell(),
      ended: () => {
        // The next one doesn't wait for the clock.
        this.#checkSoon()
        this.#settle()
        this.#tell()
      },
    })
    const { computer, version, sources, book, isPaused, now, failed } = deps
    this.#contacts = new RoutineContacts({ computer, version, sources, book, isPaused, now, failed, jobs: this.#jobs, signal: this.#leaving.signal, changed: () => this.#tell() })
  }

  /** The routines that run here, by name. */
  get running(): readonly string[] {
    return this.#jobs.all.map(({ name }) => name)
  }

  /** True while an agent works on the routine here, or is about to. */
  isAtWork(source: string, routineId: string): boolean {
    return this.#jobs.all.some(job => job.source.id === source && job.routineId === routineId)
  }

  /** Runs a routine once beside whatever else runs, on or off, and leaves its times alone. Resolves once its product gave the start, or refused it. */
  async runNow({ source: id, routineId, projectId, name, agent, account }: RunNow): Promise<Result<undefined>> {
    const source = this.#deps.sources.find(candidate => candidate.id === id)
    if (!source) throw new Error(`Unknown source ${id}`)
    this.#claiming += 1
    try {
      const { key, answer } = await this.#claim(source, routineId, { kind: "RunNow", projectId, scheduledForUtc: null, agent }, account)
      if (!answer.ok) return { ok: false, error: answer.error }
      this.#jobs.begin({ source, account, routineId, projectId, name, agent, key, start: answer.value, isByHand: true })
      // From now on its product has to hear that this computer is at it.
      this.#checkSoon()
      return { ok: true, value: undefined }
    } finally {
      this.#claiming -= 1
      this.#settle()
    }
  }

  /** Ends the agent of a routine that runs here, and resolves once its product heard it. */
  async stop(source: string, routineId: string): Promise<Result<undefined>> {
    return await this.#jobs.stop(source, routineId) ? { ok: true, value: undefined } : { ok: false, error: GONE }
  }

  /** Somebody signed in to a product. What was due there meanwhile doesn't wait for the clock. */
  async signedIn(product: string): Promise<void> {
    if (this.#contacts.isSignedOut(product)) await this.check()
  }

  /** Reports that a routine began or ended here, or that something else about them changed, until the returned function runs. */
  watch(watcher: () => void): () => void {
    this.#watchers.add(watcher)
    return () => this.#watchers.delete(watcher)
  }

  /** One that is asked for while another goes on makes that one ask the products once more. */
  check(): Promise<void> {
    this.#asked = true
    this.#checking ??= this.#check().finally(() => {
      this.#checking = undefined
      this.#settle()
    })
    return this.#checking
  }

  async idle(): Promise<void> {
    while (this.#checking || this.#claiming > 0 || this.running.length > 0 || this.#waiting.length > 0) await this.#changed.promise
  }

  /** Ends the agents that run, and still tells their products. */
  async dispose(): Promise<void> {
    this.#leaving.abort()
    clearTimeout(this.#timer)
    await Promise.allSettled([this.#checking, this.#jobs.dispose()])
    this.#waiting = []
    this.#settle()
  }

  async #check(): Promise<void> {
    while (this.#asked && !this.#leaving.signal.aborted) {
      this.#asked = false
      await this.#look()
    }
  }

  async #look(): Promise<void> {
    const { signal } = this.#leaving
    const here = this.#contacts.here()
    let isHeard = true
    try {
      const answers = await this.#contacts.ask(here, this.#waiting)
      isHeard = answers.every(answer => answer !== undefined)
      this.#waiting = this.#deps.isPaused() ? [] : answers.flatMap(due => due ?? []).sort(byTime)
      // Whatever waits for this one says so in its product at once.
      if (await this.#startNext() && this.#waiting.length > 0) this.#asked = true
      if (!this.#asked) this.#tellLine()
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      if (!signal.aborted) await this.#plan(here.length > 0, isHeard)
    }
  }

  #checkSoon(): void {
    void this.check().catch((error: unknown) => this.#deps.failed("checking", error))
  }

  /** One routine at a time. One whose agent is busy elsewhere lets the next one go first. Says whether one began. */
  async #startNext(): Promise<boolean> {
    if (this.#jobs.scheduled) return false
    for (const due of this.#waiting) {
      const { source, account, routineId, projectId, name, agent } = due
      const { key, answer } = await this.#claim(source, routineId, due, account)
      const passes = !answer.ok && (answer.refusal === undefined || PASSING.includes(answer.refusal))
      if (!passes) this.#waiting = this.#waiting.filter(other => other !== due)
      if (!answer.ok) continue
      this.#jobs.begin({ source, account, routineId, projectId, name, agent, key, start: answer.value, isByHand: false })
      return true
    }
    return false
  }

  /**
   * Asks a product for a start. Without an answer the product may hold it for this computer. With the same key it is the
   * same start, now or when it is offered again.
   */
  async #claim(source: StartSource, routineId: string, { kind, projectId, scheduledForUtc, agent }: Pick<StartClaim, "kind" | "projectId" | "scheduledForUtc" | "agent">, account: string): Promise<{ key: string, answer: ProductAnswer<ClaimedStart> }> {
    const { computer: { id: computerId, name: computerName } } = this.#deps
    const key = crypto.randomUUID()
    const claim = () => source.claim(routineId, { key, kind, projectId, scheduledForUtc, computerId, computerName, agent }, account, this.#leaving.signal)
    const answer = await claim()
    return { key, answer: isLost(answer) ? await claim() : answer }
  }

  /** The helper keeps the same time, for when this program is gone by then. While routines are off it has nothing to wake for. */
  async #plan(hasRoutines: boolean, isHeard: boolean): Promise<void> {
    const now = this.#deps.now()
    const on = hasRoutines && !this.#deps.isPaused()
    const due = on ? this.#contacts.nextTimes.filter(time => time > now) : []
    const at = nextContact({ on, running: this.running.length > 0, waiting: this.#waiting.length > 0, due }, now)
    const again = at ?? (hasRoutines && !isHeard ? new Date(now.getTime() + SAY_AGAIN_MS) : undefined)
    clearTimeout(this.#timer)
    if (again) this.#timer = setTimeout(() => this.#checkSoon(), again.getTime() - now.getTime())
    await this.#deps.wake.set(at)
  }

  /** The products say in the rows of what waits what it waits for. */
  #tellLine(): void {
    const line = this.#waiting.length === 0 ? "" : [this.#jobs.scheduled?.start.startId, ...this.#waiting.map(({ source, routineId, projectId }) => `${source.id}/${routineId}/${projectId}`)].join()
    if (line === this.#line) return
    this.#line = line
    this.#tell()
  }

  /** Lets whoever waits for the end look again. */
  #settle(): void {
    this.#changed.resolve(undefined)
    this.#changed = Promise.withResolvers()
  }

  #tell(): void {
    for (const watcher of [...this.#watchers]) watcher()
  }
}

/** A catch-up has no time and comes last. */
function byTime(one: Due, other: Due): number {
  const timeOf = ({ scheduledForUtc }: Due) => scheduledForUtc === null ? Number.MAX_SAFE_INTEGER : Date.parse(scheduledForUtc)
  return timeOf(one) - timeOf(other)
}
