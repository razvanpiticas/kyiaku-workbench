import type { Failure, Result } from "@workbench/contracts"

import { CONTACT_MS, nextContact } from "../domain/wake.ts"
import { isLost, type ProductAnswer } from "./product-answer.ts"
import type { RoutineBook } from "./routine-book.ts"
import { RoutineContacts, type Due, type StartClaim, type StartSource } from "./routine-contacts.ts"
import { RoutineJobs, type ClaimedStart, type RoutineAgents, type StartHolder } from "./routine-jobs.ts"
import { GONE, RoutinesNow, type RunNow } from "./routine-now.ts"
import type { ThisComputer } from "./routine-rows.ts"
import type { RoutineWork, WakePlan } from "./routine-work.ts"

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
  /** What the member runs now. */
  readonly #now: RoutinesNow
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
    this.#now = new RoutinesNow({
      jobs: this.#jobs,
      // From now on its product has to hear that this computer is at it.
      began: () => this.#checkSoon(),
      over: () => {
        this.#settle()
        this.#tell()
      },
      failed: error => deps.failed("running", error),
    })
  }

  /** The routines that run here, by name. */
  get running(): readonly string[] {
    return this.#jobs.all.map(({ name }) => name)
  }

  /** True while an agent works on the routine here, or is about to, also between two projects of a Run now for several. */
  isAtWork(source: string, routineId: string): boolean {
    return this.#jobs.all.some(isOf(source, routineId)) || this.#now.isAtWork(source, routineId)
  }

  /**
   * Runs a routine once beside whatever else runs, on or off, and leaves its times alone. One for several projects works
   * on them one after another. Resolves once its product gave the first start, or refused them all.
   */
  runNow({ source: id, ...asked }: Omit<RunNow, "source"> & { readonly source: string }): Promise<Result<undefined>> {
    const source = this.#deps.sources.find(candidate => candidate.id === id)
    if (!source) throw new Error(`Unknown source ${id}`)
    const { routineId, agent, account } = asked
    return this.#now.run({ ...asked, source }, projectId => this.#claim(source, routineId, { kind: "RunNow", projectId, scheduledForUtc: null, agent }, account))
  }

  /**
   * Ends the agent of a routine that runs here, and with it every project that this run has yet to reach. Resolves once
   * its product heard it.
   */
  async stop(source: string, routineId: string): Promise<Result<undefined>> {
    const isIt = isOf(source, routineId)
    const { scheduled } = this.#jobs
    const missing = scheduled && isIt(scheduled) ? await this.#cancelWaiting(isIt) : undefined
    const wasHere = await this.#now.stop(source, routineId)
    if (missing) return { ok: false, error: missing }
    return wasHere ? { ok: true, value: undefined } : { ok: false, error: GONE }
  }

  /** The routine that runs here while this one waits for its turn. Not every product keeps that. */
  waitsFor(source: string, routineId: string): string | undefined {
    return this.#waiting.some(isOf(source, routineId)) ? this.#jobs.scheduled?.name : undefined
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
    while (this.#checking || this.#now.isBusy || this.running.length > 0 || this.#waiting.length > 0) await this.#changed.promise
  }

  /** Ends the agents that run, and still tells their products. */
  async dispose(): Promise<void> {
    this.#leaving.abort()
    this.#now.leave()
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
      void this.#jobs.begin({ source, account, routineId, projectId, name, agent, key, start: answer.value, isByHand: false })
      return true
    }
    return false
  }

  /**
   * Ends what waits of a routine for all projects behind the one it works on. The product has a time for each project,
   * so each is taken and ended. Comes back with what kept one from it, which then still runs.
   */
  async #cancelWaiting(isIt: (due: Due) => boolean): Promise<Failure | undefined> {
    const behind = this.#waiting.filter(isIt)
    this.#waiting = this.#waiting.filter(due => !isIt(due))
    const answers = await Promise.all(behind.map(async due => {
      const { source, account, routineId, projectId, name, agent } = due
      const { key, answer } = await this.#claim(source, routineId, due, account)
      if (answer.ok) await this.#jobs.cancel({ source, account, routineId, projectId, name, agent, key, start: answer.value, isByHand: false })
      return answer
    }))
    // A refused one is no longer this computer's to start.
    return answers.flatMap(answer => answer.ok || answer.refusal !== undefined ? [] : [answer.error])[0]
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

/** Whether a piece of work is for this routine. */
function isOf(source: string, routineId: string): (work: { readonly source: StartHolder, readonly routineId: string }) => boolean {
  return work => work.source.id === source && work.routineId === routineId
}

/** A catch-up has no time and comes last. */
function byTime(one: Due, other: Due): number {
  const timeOf = ({ scheduledForUtc }: Due) => scheduledForUtc === null ? Number.MAX_SAFE_INTEGER : Date.parse(scheduledForUtc)
  return timeOf(one) - timeOf(other)
}
