import type { Agent, Failure, Result } from "@workbench/contracts"

import { CONTACT_MS, nextContact, onThisClock } from "../domain/wake.ts"
import { isLost, needsSignIn, type ProductAnswer } from "./product-answer.ts"
import { isDutyOf, relisted, type BookedRoutines, type NotStarted, type RoutineBook, type RoutineReading } from "./routine-book.ts"
import { RoutineJobs, type ClaimedStart, type RoutineAgents, type StartHolder } from "./routine-jobs.ts"
import { runsHere, type ProductRoutine, type ThisComputer } from "./routine-rows.ts"
import type { RoutineWork, WakePlan } from "./routine-work.ts"

/** What a product told about a scheduled time that this computer may start. */
interface DueStart {
  readonly routineId: string
  readonly projectId: string | null
  readonly kind: "Scheduled" | "CatchUp"
  readonly scheduledForUtc: string | null
  readonly name: string
}

/** What this computer tells a product when it asks what is due. */
export interface ComputerContact {
  readonly computerId: string
  readonly computerName: string
  readonly workbenchVersion: string
  readonly isPaused: boolean
  readonly running: readonly string[]
  readonly waiting: readonly { readonly routineId: string, readonly projectId: string | null, readonly scheduledForUtc: string | null, readonly forRoutine: string }[]
  readonly notStarted: readonly NotStarted[]
}

interface ContactAnswer {
  readonly nowUtc: string
  readonly due: readonly DueStart[]
  readonly next: readonly { readonly routineId: string, readonly nextUtc: string }[]
  readonly open: readonly { readonly startId: string, readonly state: "Claimed" | "Running" }[]
  readonly stop: readonly string[]
}

interface StartClaim {
  readonly key: string
  readonly kind: DueStart["kind"] | "RunNow"
  readonly projectId: string | null
  readonly scheduledForUtc: string | null
  readonly computerId: string
  readonly computerName: string
  readonly agent: Agent
}

/** The starts of one service of a product. Nothing is sent once another account than the given one is signed in there. */
export interface StartSource extends StartHolder {
  list(signal: AbortSignal): Promise<ProductAnswer<RoutineReading>>
  contact(contact: ComputerContact, account: string, signal: AbortSignal): Promise<ProductAnswer<ContactAnswer>>
  claim(routine: string, claim: StartClaim, account: string, signal: AbortSignal): Promise<ProductAnswer<ClaimedStart>>
}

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

/** The routines of one source that this computer runs as one account. None, while only a Run now is at work there. */
interface Here {
  readonly source: StartSource
  readonly account: string
  readonly routines: readonly ProductRoutine[]
}

/** The next scheduled time of a routine: the product's own, and when that is by this computer's clock. */
interface NextTime {
  readonly routineId: string
  readonly utc: string
  readonly at: Date
}

interface Due extends DueStart {
  readonly source: StartSource
  readonly account: string
  readonly agent: Agent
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
  /** The next times of each account's routines. */
  readonly #next = new Map<string, readonly NextTime[]>()
  /** The products that couldn't be asked, because the account of a routine isn't signed in there. */
  readonly #signedOut = new Set<string>()
  readonly #jobs: RoutineJobs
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
  }

  /** The routines that run here, by name. */
  get running(): readonly string[] {
    return this.#jobs.all.map(({ name }) => name)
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
    if (this.#signedOut.has(product)) await this.check()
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
    const here = this.#here()
    let isHeard = true
    try {
      this.#signedOut.clear()
      const answers = await Promise.all(here.map(routines => this.#contact(routines)))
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

  /**
   * What runs on this computer, on or off, as the products said last, and what is at work here. A routine keeps the
   * account that turned it on.
   */
  #here(): Here[] {
    const { sources, book, computer } = this.#deps
    const booked = book.read()
    return sources.flatMap(source => {
      const own = booked.get(source.id)?.routines.filter(routine => runsHere(routine, computer)) ?? []
      const accounts = new Set([
        ...own.flatMap(({ runner }) => runner ? [runner.account.id] : []),
        ...this.#jobs.all.filter(job => job.source.id === source.id).map(({ account }) => account),
      ])
      return [...accounts].map(account => ({ source, account, routines: own.filter(({ runner }) => runner?.account.id === account) }))
    })
  }

  /** Asks one product what is due here. Nothing comes back when it can't be asked. */
  async #contact(here: Here): Promise<Due[] | undefined> {
    const { computer, version, isPaused, now } = this.#deps
    const { signal } = this.#leaving
    const { source, account, routines } = here
    const key = `${source.id}/${account}`
    const isOwn = (work: { readonly source: StartHolder, readonly account: string }) => work.source === source && work.account === account
    const atWork = this.#jobs.all.filter(isOwn)
    const answer = await source.contact({
      computerId: computer.id, computerName: computer.name, workbenchVersion: version, isPaused: isPaused(),
      running: atWork.map(({ start: { startId } }) => startId),
      waiting: this.#waitingFor(isOwn),
      notStarted: this.#notStarted(here),
    }, account, signal)
    if (!answer.ok) {
      const times = this.#next.get(key) ?? routines.flatMap(({ id, isOn, nextUtc }) => isOn && nextUtc !== null ? [{ routineId: id, utc: nextUtc, at: new Date(nextUtc) }] : [])
      this.#next.set(key, times)
      if (needsSignIn(answer)) await this.#noteMissed(here, times)
      return undefined
    }
    const { nowUtc, due, next, open, stop } = answer.value
    this.#next.set(key, next.map(({ routineId, nextUtc }) => ({ routineId, utc: nextUtc, at: onThisClock(new Date(nextUtc), new Date(nowUtc), now()) })))
    for (const startId of stop) this.#jobs.drop(startId)
    for (const { startId, state } of open.filter(({ startId }) => !this.#jobs.all.some(({ start }) => start.startId === startId))) {
      // Its agent ended with the Workbench that started it, or the product never heard how it ended.
      const ending = this.#jobs.endingOf(startId) ?? (state === "Running" ? this.#jobs.cutOff : undefined)
      if (ending) await source.end(startId, ending, account, signal)
    }
    await this.#bringUpToDate(here, next)
    if (this.#notStarted(here).length > 0) {
      await this.#book(source, booked => ({ ...booked, notStarted: booked.notStarted.filter(({ routineId }) => !routines.some(({ id }) => id === routineId)) }))
      this.#tell()
    }
    const known = this.#booked(source)?.routines
    return due.filter(({ routineId, projectId }) => !atWork.some(work => work.routineId === routineId && work.projectId === projectId)).flatMap(time => {
      const agent = known?.find(({ id }) => id === time.routineId)?.runner?.agent
      return agent ? [{ ...time, source, account, agent }] : []
    })
  }

  #booked(source: StartSource): BookedRoutines | undefined {
    return this.#deps.book.read().get(source.id)
  }

  /** The times of these routines that their product couldn't even be asked for. */
  #notStarted({ source, routines }: Here): readonly NotStarted[] {
    return this.#booked(source)?.notStarted.filter(({ routineId }) => routines.some(({ id }) => id === routineId)) ?? []
  }

  /** Keeps the times that came while the account isn't signed in, also for a start of Workbench after this one. */
  async #noteMissed(here: Here, times: readonly NextTime[]): Promise<void> {
    const { now, isPaused } = this.#deps
    const { source, routines } = here
    this.#signedOut.add(source.product)
    if (isPaused()) return
    const noted = this.#notStarted(here)
    const missed = times.filter(({ at, utc, routineId }) => at <= now() && !noted.some(known => known.routineId === routineId && known.scheduledForUtc === utc)).flatMap(({ routineId, utc }) => {
      const routine = routines.find(({ id }) => id === routineId)
      return routine?.isOn ? [{ routineId, projectId: routine.projectId, scheduledForUtc: utc, reason: "SignedOut" } as const] : []
    })
    if (missed.length === 0) return
    await this.#book(source, booked => ({ ...booked, notStarted: [...booked.notStarted, ...missed] }))
    this.#tell()
  }

  #waitingFor(isOwn: (due: Due) => boolean): ComputerContact["waiting"] {
    const first = this.#jobs.scheduled
    if (!first) return []
    return this.#waiting.filter(isOwn).map(({ routineId, projectId, scheduledForUtc }) => ({ routineId, projectId, scheduledForUtc, forRoutine: first.name }))
  }

  /**
   * Reads the routines again when the product runs others here than the book says, because somebody changed that
   * elsewhere, or when it just heard that nothing starts here, or that something does again. Otherwise only their next
   * times are kept, for a start that can't ask.
   */
  async #bringUpToDate({ source, account, routines }: Here, next: readonly { readonly routineId: string, readonly nextUtc: string }[]): Promise<void> {
    const { computer, isPaused } = this.#deps
    const times = new Map(next.map(({ routineId, nextUtc }) => [routineId, nextUtc]))
    const booked = routines.filter(routine => isDutyOf(routine, computer) && routine.nextUtc !== null)
    const wasPaused = routines.some(({ runner }) => runner?.pausedSinceUtc != null)
    if (booked.length !== times.size || booked.some(({ id }) => !times.has(id)) || routines.length > 0 && wasPaused !== isPaused()) {
      const list = await source.list(this.#leaving.signal)
      if (!list.ok || list.value.account.id !== account) return
      await this.#book(source, before => relisted(before, list.value, computer))
      this.#tell()
    } else if (booked.some(({ id, nextUtc }) => Date.parse(nextUtc ?? "") !== Date.parse(times.get(id) ?? ""))) {
      await this.#book(source, before => ({ ...before, routines: before.routines.map(routine => ({ ...routine, nextUtc: times.get(routine.id) ?? routine.nextUtc })) }))
    }
  }

  /** Only the next start of Workbench needs it from the disk. */
  async #book(source: StartSource, change: (booked: BookedRoutines) => BookedRoutines): Promise<void> {
    const { book, failed } = this.#deps
    const booked = this.#booked(source)
    if (booked) await book.write(source.id, change(booked)).catch((error: unknown) => failed("keeping", error))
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
    const due = on ? [...this.#next.values()].flat().map(({ at }) => at).filter(time => time > now) : []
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
