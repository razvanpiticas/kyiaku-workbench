import type { Agent, Failure, Result } from "@workbench/contracts"

import { nextContact, onThisClock } from "../domain/wake.ts"
import { runsHere, type ThisComputer } from "./routine-rows.ts"
import type { RoutineWork, WakePlan } from "./routine-work.ts"
import type { RoutineBook, RoutineReading } from "./routines.ts"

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
  readonly notStarted: readonly []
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

/** A product's answer. A refusal by its own rules has a reason beside the sentence. */
export type ProductAnswer<T> = { readonly ok: true, readonly value: T } | { readonly ok: false, readonly error: Failure, readonly refusal?: string }

/** The starts of one service of a product. Nothing is sent once another account than the given one is signed in there. */
export interface StartSource {
  readonly id: string
  readonly product: string
  list(signal: AbortSignal): Promise<Result<RoutineReading>>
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

/** A source with routines of this computer, and what is known of them. */
interface Here {
  readonly source: StartSource
  readonly reading: RoutineReading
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
  /** The next times of each source, by this computer's clock. */
  readonly #next = new Map<string, readonly Date[]>()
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

  /** Reports that a routine began or ended here, until the returned function runs. */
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
    try {
      while (this.#asked && !signal.aborted) {
        this.#asked = false
        here = await this.#here()
        const due = (await Promise.all(here.map(source => this.#contact(source)))).flat().sort(byTime)
        this.#waiting = this.#deps.isPaused() ? [] : due
        await this.#startNext()
      }
    } catch (error) {
      if (!signal.aborted) throw error
    } finally {
      if (!signal.aborted) await this.#plan(here.length > 0 && !this.#deps.isPaused())
    }
  }

  /** The sources that have a routine of this computer, on or off, as they said last. */
  async #here(): Promise<Here[]> {
    const { sources, book, computer } = this.#deps
    const booked = await book.read()
    return sources.flatMap(source => {
      const reading = booked.get(source.id)
      return reading?.routines.some(routine => runsHere(routine, computer)) ? [{ source, reading }] : []
    })
  }

  /** Asks one product what is due here. Nothing is when it can't be asked. */
  async #contact({ source, reading }: Here): Promise<Due[]> {
    const { computer, version, isPaused, now } = this.#deps
    const { signal } = this.#leaving
    const { account: { id: account } } = reading
    const job = this.#job?.due.source === source ? this.#job : undefined
    const answer = await source.contact({
      computerId: computer.id, computerName: computer.name, workbenchVersion: version, isPaused: isPaused(),
      running: job ? [job.start.startId] : [],
      waiting: this.#waitingFor(source),
      notStarted: [],
    }, account, signal)
    if (!answer.ok) {
      if (!this.#next.has(source.id)) this.#next.set(source.id, reading.routines.flatMap(({ isOn, nextUtc }) => isOn && nextUtc !== null ? [new Date(nextUtc)] : []))
      return []
    }
    const { nowUtc, due, next, open, stop } = answer.value
    this.#next.set(source.id, next.map(({ nextUtc }) => onThisClock(new Date(nextUtc), new Date(nowUtc), now())))
    if (job && stop.includes(job.start.startId)) job.stop.abort()
    // Its agent ended with the Workbench that started it, or the product never heard how it ended.
    for (const { startId } of open.filter(({ startId, state }) => state === "Running" && startId !== this.#job?.start.startId)) {
      await source.end(startId, this.#endings.get(startId) ?? this.#cutOff(), account, signal)
    }
    const { routines } = await this.#bringUpToDate(source, reading, next.map(({ routineId }) => routineId))
    return due.filter(({ routineId }) => routineId !== job?.due.routineId).flatMap(time => {
      const agent = routines.find(({ id }) => id === time.routineId)?.runner?.agent
      return agent ? [{ ...time, source, account, agent }] : []
    })
  }

  #waitingFor(source: StartSource): ComputerContact["waiting"] {
    const job = this.#job
    if (!job) return []
    return this.#waiting.filter(due => due.source === source).map(({ routineId, projectId, scheduledForUtc }) => ({ routineId, projectId, scheduledForUtc, forRoutine: job.due.name }))
  }

  /** Reads the routines again when the product runs others here than the book says: somebody changed that elsewhere. */
  async #bringUpToDate(source: StartSource, reading: RoutineReading, onHere: readonly string[]): Promise<RoutineReading> {
    const { computer, book, failed } = this.#deps
    const booked = reading.routines.filter(routine => routine.isOn && routine.nextUtc !== null && runsHere(routine, computer)).map(({ id }) => id)
    if (booked.length === onHere.length && booked.every(id => onHere.includes(id))) return reading
    const list = await source.list(this.#leaving.signal)
    if (!list.ok || list.value.account.id !== reading.account.id) return reading
    // Only the next start of Workbench needs it from the disk.
    await book.write(source.id, list.value).catch((error: unknown) => failed("keeping", error))
    return list.value
  }

  /** One routine at a time. One whose agent is busy elsewhere lets the next one go first. */
  async #startNext(): Promise<void> {
    const { computer } = this.#deps
    const { signal } = this.#leaving
    if (this.#job) return
    for (const due of this.#waiting) {
      const { source, account, routineId, kind, projectId, scheduledForUtc, agent } = due
      const key = crypto.randomUUID()
      const claimed = await source.claim(routineId, { key, kind, projectId, scheduledForUtc, computerId: computer.id, computerName: computer.name, agent }, account, signal)
      // Without an answer the product may hold the start for this computer. It offers it again, and it is the same one.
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
      if (!began.ok && began.refusal === undefined) began = await source.begin(start.startId, key, account, signal)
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

  /** The helper keeps the same time, for when this program is gone by then. */
  async #plan(on: boolean): Promise<void> {
    const now = this.#deps.now()
    const due = [...this.#next.values()].flat().filter(time => time > now)
    const at = nextContact({ on, running: this.#job !== undefined, waiting: this.#waiting.length > 0, due }, now)
    clearTimeout(this.#timer)
    if (at) this.#timer = setTimeout(() => void this.check().catch((error: unknown) => this.#deps.failed("checking", error)), at.getTime() - now.getTime())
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
