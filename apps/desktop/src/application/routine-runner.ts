import type { Agent, Result } from "@workbench/contracts"

import { CONTACT_MS, nextContact, onThisClock } from "../domain/wake.ts"
import { isLost, needsSignIn, type ProductAnswer } from "./product-answer.ts"
import { isDutyOf, relisted, type Account, type BookedRoutines, type NotStarted, type RoutineBook, type RoutineReading } from "./routine-book.ts"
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
  readonly kind: DueStart["kind"]
  readonly projectId: string | null
  readonly scheduledForUtc: string | null
  readonly computerId: string
  readonly computerName: string
  readonly agent: Agent
}

/** The start that this computer holds, with the text its agent begins with. */
interface ClaimedStart {
  readonly startId: string
  readonly instructions: string
  readonly paidServices: readonly string[]
}

export interface StartEnding {
  /** "Ended" is an agent that ended by itself, however its work went. */
  readonly outcome: "Ended" | "Failed" | "Stopped"
  readonly reason: string | null
}

/** The starts of one service of a product. Nothing is sent once another account than the given one is signed in there. */
export interface StartSource {
  readonly id: string
  readonly product: string
  list(signal: AbortSignal): Promise<ProductAnswer<RoutineReading>>
  contact(contact: ComputerContact, account: string, signal: AbortSignal): Promise<ProductAnswer<ContactAnswer>>
  claim(routine: string, claim: StartClaim, account: string, signal: AbortSignal): Promise<ProductAnswer<ClaimedStart>>
  /** Said before the agent is started, so one start never has two. */
  begin(start: string, key: string, account: string, signal: AbortSignal): Promise<ProductAnswer<unknown>>
  end(start: string, ending: StartEnding, account: string, signal: AbortSignal): Promise<ProductAnswer<unknown>>
}

export interface RoutineJob {
  readonly agent: Agent
  readonly product: string
  /** The account that the agent works as in that product, from its first request to its last. */
  readonly account: string
  readonly prompt: string
  /** The services that cost balance and that it may use. */
  readonly paidServices: readonly string[]
}

/** The member's own agents, at work without anybody there. */
export interface RoutineAgents {
  /** Says why the agent can't work now. */
  ready(agent: Agent, signal: AbortSignal): Promise<Result<undefined>>
  /** Resolves once the agent ended by itself. Aborting ends it, and rejects. */
  work(job: RoutineJob, signal: AbortSignal): Promise<Result<undefined>>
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

/** The routines of one source that this computer runs as one account. */
interface Here {
  readonly source: StartSource
  readonly account: Account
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

/** The routine that runs. */
interface Job {
  readonly due: Due
  readonly start: ClaimedStart
  readonly stop: AbortController
  ended: Promise<void>
}

/** What stands in the way of a start and passes. The product keeps the time, so it is asked for again. */
const PASSING: readonly (string | undefined)[] = ["AgentBusy", "AlreadyRunning"]
/** How long a product that didn't hear that nothing starts here any more waits to be told again. */
const SAY_AGAIN_MS = CONTACT_MS.waiting
/** Whoever leaves Workbench doesn't wait longer than this for a product. */
const LEAVING_MS = 5000

/**
 * Runs the routines of this computer. The products say what is due, and hold every start: this asks them in time, starts
 * one agent after the other, and tells what became of each. Without a window it goes on the same way.
 */
export class RoutineRunner implements RoutineWork {
  readonly #deps: RunnerDependencies
  readonly #leaving = new AbortController()
  readonly #watchers = new Set<() => void>()
  /** The next times of each account's routines. */
  readonly #next = new Map<string, readonly NextTime[]>()
  /** The products that couldn't be asked, because the account of a routine isn't signed in there. */
  readonly #signedOut = new Set<string>()
  /** How starts ended, for a product that may not have heard it. */
  readonly #endings = new Map<string, StartEnding>()
  #checking: Promise<void> | undefined
  #asked = false
  #job: Job | undefined
  /** What is due and waits for the routine that runs, or for its agent. The earliest comes first. */
  #waiting: readonly Due[] = []
  #timer: NodeJS.Timeout | undefined
  #changed = Promise.withResolvers<undefined>()

  constructor(deps: RunnerDependencies) {
    this.#deps = deps
  }

  /** The routine that runs here, by name. */
  get running(): string | undefined {
    return this.#job?.due.name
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
    while (this.#checking || this.#job || this.#waiting.length > 0) await this.#changed.promise
  }

  /** Ends the agent that runs, and still tells its product. */
  async dispose(): Promise<void> {
    this.#leaving.abort()
    clearTimeout(this.#timer)
    this.#job?.stop.abort()
    await Promise.allSettled([this.#checking, this.#job?.ended])
    this.#waiting = []
    this.#settle()
  }

  async #check(): Promise<void> {
    const { signal } = this.#leaving
    let here: readonly Here[] = []
    let isHeard = true
    try {
      while (this.#asked && !signal.aborted) {
        this.#asked = false
        here = this.#here()
        this.#signedOut.clear()
        const answers = await Promise.all(here.map(routines => this.#contact(routines)))
        isHeard = answers.every(answer => answer !== undefined)
        this.#waiting = this.#deps.isPaused() ? [] : answers.flatMap(due => due ?? []).sort(byTime)
        await this.#startNext()
      }
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      if (!signal.aborted) await this.#plan(here.length > 0, isHeard)
    }
  }

  /** What runs on this computer, on or off, as the products said last. A routine keeps the account that turned it on. */
  #here(): Here[] {
    const { sources, book, computer } = this.#deps
    const booked = book.read()
    return sources.flatMap(source => {
      const own = booked.get(source.id)?.routines.filter(routine => runsHere(routine, computer)) ?? []
      const accounts = new Map(own.flatMap(({ runner }) => runner ? [[runner.account.id, runner.account] as const] : []))
      return [...accounts.values()].map(account => ({ source, account, routines: own.filter(({ runner }) => runner?.account.id === account.id) }))
    })
  }

  /** Asks one product what is due here. Nothing comes back when it can't be asked. */
  async #contact(here: Here): Promise<Due[] | undefined> {
    const { computer, version, isPaused, now } = this.#deps
    const { signal } = this.#leaving
    const { source, account: { id: account }, routines } = here
    const key = `${source.id}/${account}`
    const isOwn = (due: Due) => due.source === source && due.account === account
    const job = this.#job && isOwn(this.#job.due) ? this.#job : undefined
    const answer = await source.contact({
      computerId: computer.id, computerName: computer.name, workbenchVersion: version, isPaused: isPaused(),
      running: job ? [job.start.startId] : [],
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
    if (job && stop.includes(job.start.startId)) job.stop.abort()
    // Its agent ended with the Workbench that started it, or the product never heard how it ended.
    for (const { startId } of open.filter(({ startId, state }) => state === "Running" && startId !== this.#job?.start.startId)) {
      await source.end(startId, this.#endings.get(startId) ?? this.#cutOff(), account, signal)
    }
    await this.#bringUpToDate(here, next)
    if (this.#notStarted(here).length > 0) {
      await this.#book(source, booked => ({ ...booked, notStarted: booked.notStarted.filter(({ routineId }) => !routines.some(({ id }) => id === routineId)) }))
      this.#tell()
    }
    const known = this.#booked(source)?.routines
    return due.filter(({ routineId }) => routineId !== job?.due.routineId).flatMap(time => {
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
    const job = this.#job
    if (!job) return []
    return this.#waiting.filter(isOwn).map(({ routineId, projectId, scheduledForUtc }) => ({ routineId, projectId, scheduledForUtc, forRoutine: job.due.name }))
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
    if (booked.length !== times.size || booked.some(({ id }) => !times.has(id)) || wasPaused !== isPaused()) {
      const list = await source.list(this.#leaving.signal)
      if (!list.ok || list.value.account.id !== account.id) return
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

  /** One routine at a time. One whose agent is busy elsewhere lets the next one go first. */
  async #startNext(): Promise<void> {
    const { computer } = this.#deps
    const { signal } = this.#leaving
    if (this.#job) return
    for (const due of this.#waiting) {
      const { source, account, routineId, kind, projectId, scheduledForUtc, agent } = due
      const key = crypto.randomUUID()
      const claim = () => source.claim(routineId, { key, kind, projectId, scheduledForUtc, computerId: computer.id, computerName: computer.name, agent }, account, signal)
      let claimed = await claim()
      // Without an answer the product may hold the start for this computer. With the same key it is the same start, now or when it is offered again.
      if (isLost(claimed)) claimed = await claim()
      const passes = !claimed.ok && (claimed.refusal === undefined || PASSING.includes(claimed.refusal))
      if (!passes) this.#waiting = this.#waiting.filter(other => other !== due)
      if (!claimed.ok) continue
      const job: Job = { due, start: claimed.value, stop: new AbortController(), ended: Promise.resolve() }
      this.#job = job
      job.ended = this.#run(job, key).catch((error: unknown) => this.#deps.failed("running", error)).finally(() => {
        this.#job = undefined
        // The next one doesn't wait for the clock.
        void this.check().catch((error: unknown) => this.#deps.failed("checking", error))
        this.#settle()
        this.#tell()
      })
      return
    }
  }

  async #run(job: Job, key: string): Promise<void> {
    const { due: { agent, source, account }, start, stop: { signal } } = job
    const { agents } = this.#deps
    try {
      const ready = await agents.ready(agent, signal)
      if (!ready.ok) return await this.#end(job, { outcome: "Failed", reason: ready.error.reason })
      let began = await source.begin(start.startId, key, account, signal)
      if (isLost(began)) began = await source.begin(start.startId, key, account, signal)
      // Refused, another claim has it. Unanswered twice, nobody knows, so no agent starts.
      if (!began.ok) return began.refusal === undefined ? await this.#end(job, { outcome: "Failed", reason: began.error.reason }) : undefined
      this.#tell()
      const worked = await agents.work({ agent, product: source.product, account, prompt: start.instructions, paidServices: start.paidServices }, signal)
      await this.#end(job, { outcome: "Ended", reason: worked.ok ? null : worked.error.reason })
    } catch (error) {
      // The product ended this start itself, so it knows.
      if (signal.aborted && !this.#leaving.signal.aborted) return
      await this.#end(job, this.#leaving.signal.aborted ? this.#cutOff() : { outcome: "Failed", reason: "Workbench couldn't run the agent." })
      if (!signal.aborted) throw error
    }
  }

  async #end({ due: { source, account }, start: { startId } }: Job, ending: StartEnding): Promise<void> {
    this.#endings.set(startId, ending)
    const heard = await source.end(startId, ending, account, this.#leaving.signal.aborted ? AbortSignal.timeout(LEAVING_MS) : new AbortController().signal)
    if (heard.ok) this.#endings.delete(startId)
  }

  #cutOff(): StartEnding {
    return { outcome: "Failed", reason: `Workbench stopped during the run on ${this.#deps.computer.name}.` }
  }

  /** The helper keeps the same time, for when this program is gone by then. While routines are off it has nothing to wake for. */
  async #plan(hasRoutines: boolean, isHeard: boolean): Promise<void> {
    const now = this.#deps.now()
    const on = hasRoutines && !this.#deps.isPaused()
    const due = on ? [...this.#next.values()].flat().map(({ at }) => at).filter(time => time > now) : []
    const at = nextContact({ on, running: this.#job !== undefined, waiting: this.#waiting.length > 0, due }, now)
    const again = at ?? (hasRoutines && !isHeard ? new Date(now.getTime() + SAY_AGAIN_MS) : undefined)
    clearTimeout(this.#timer)
    if (again) this.#timer = setTimeout(() => void this.check().catch((error: unknown) => this.#deps.failed("checking", error)), again.getTime() - now.getTime())
    await this.#deps.wake.set(at)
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
