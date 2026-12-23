import type { Agent, Result } from "@workbench/contracts"

import { isLost, type ProductAnswer } from "./product-answer.ts"

/** The start that this computer holds, with the text its agent begins with. */
export interface ClaimedStart {
  readonly startId: string
  readonly instructions: string
  readonly paidServices: readonly string[]
}

export interface StartEnding {
  /** "Ended" is an agent that ended by itself, however its work went. */
  readonly outcome: "Ended" | "Failed" | "Stopped"
  readonly reason: string | null
}

/** The product that holds a start, and hears how its work goes. */
export interface StartHolder {
  readonly id: string
  readonly product: string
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

/** A start that this computer claimed, and what it is a start of. */
export interface ClaimedWork {
  readonly source: StartHolder
  readonly account: string
  readonly routineId: string
  readonly projectId: string | null
  readonly name: string
  readonly agent: Agent
  /** The member pressed Run now. It takes nobody's turn, and nobody waits for it. */
  readonly isByHand: boolean
  /** What the start was claimed with. */
  readonly key: string
  readonly start: ClaimedStart
}

/** One start whose agent is at work, or about to be. */
interface Job extends ClaimedWork {
  readonly stop: AbortController
  /** What its product hears once the agent that was ended is gone. Without one the product ended the start itself, so it knows. */
  ending?: StartEnding
  ended: Promise<void>
}

interface RoutineJobsDependencies {
  readonly computerName: string
  readonly agents: RoutineAgents
  /** An agent began. */
  readonly began: () => void
  /** An agent is gone and its product was told. */
  readonly ended: () => void
  readonly failed: (error: unknown) => void
}

const STOPPED: StartEnding = { outcome: "Stopped", reason: null }
/** Whoever leaves Workbench doesn't wait longer than this for a product. */
const LEAVING_MS = 5000

/** Works on the starts that this computer claimed: one agent for each, begun once, and its product hears what became of it. */
export class RoutineJobs {
  readonly #deps: RoutineJobsDependencies
  readonly #jobs = new Set<Job>()
  /** How starts ended, for a product that may not have heard it. */
  readonly #endings = new Map<string, StartEnding>()
  #isLeaving = false

  constructor(deps: RoutineJobsDependencies) {
    this.#deps = deps
  }

  /** What is at work, the earliest first. */
  get all(): readonly ClaimedWork[] {
    return [...this.#jobs]
  }

  /** The one that runs because its time came. The others wait for it. */
  get scheduled(): ClaimedWork | undefined {
    return this.all.find(({ isByHand }) => !isByHand)
  }

  /** Starts the agent of a claimed start. Resolves once it is gone and its product was told. */
  begin(work: ClaimedWork): Promise<void> {
    const job: Job = { ...work, stop: new AbortController(), ended: Promise.resolve() }
    this.#jobs.add(job)
    job.ended = this.#run(job).catch(this.#deps.failed).finally(() => {
      this.#jobs.delete(job)
      this.#deps.ended()
    })
    return job.ended
  }

  /** Ends the agent of a start that its product has given up. */
  drop(startId: string): void {
    for (const job of this.#jobs) if (job.start.startId === startId) job.stop.abort()
  }

  /** Ends the agent of a routine for the member. Nothing comes back when none works on it here. */
  async stop(source: string, routineId: string): Promise<boolean> {
    const jobs = [...this.#jobs].filter(job => job.source.id === source && job.routineId === routineId)
    await Promise.all(jobs.map(job => this.#end(job, STOPPED)))
    return jobs.length > 0
  }

  /** Ends a start for the member before an agent began on it. */
  async cancel(work: ClaimedWork): Promise<void> {
    await this.#tell(work, STOPPED)
  }

  /** How a start ended that its product still holds for this computer, although no agent works on it here. */
  endingOf(startId: string): StartEnding | undefined {
    return this.#endings.get(startId)
  }

  /** How a start ends whose Workbench is gone. */
  get cutOff(): StartEnding {
    return { outcome: "Failed", reason: `Workbench stopped during the run on ${this.#deps.computerName}.` }
  }

  /** Ends every agent, and still tells the products. */
  async dispose(): Promise<void> {
    this.#isLeaving = true
    await Promise.all([...this.#jobs].map(job => this.#end(job, this.cutOff)))
  }

  /** The first reason to end an agent counts. */
  #end(job: Job, ending: StartEnding): Promise<void> {
    if (!job.stop.signal.aborted) {
      job.ending = ending
      job.stop.abort()
    }
    return job.ended
  }

  async #run(job: Job): Promise<void> {
    const { agent, source, account, key, start: { startId, instructions, paidServices }, stop: { signal } } = job
    const { agents, began } = this.#deps
    try {
      const ready = await agents.ready(agent, signal)
      if (!ready.ok) return await this.#tell(job, { outcome: "Failed", reason: ready.error.reason })
      let begun = await source.begin(startId, key, account, signal)
      if (isLost(begun)) begun = await source.begin(startId, key, account, signal)
      // Refused, another claim has it. Unanswered twice, nobody knows, so no agent starts.
      if (!begun.ok) return begun.refusal === undefined ? await this.#tell(job, { outcome: "Failed", reason: begun.error.reason }) : undefined
      began()
      const worked = await agents.work({ agent, product: source.product, account, prompt: instructions, paidServices }, signal)
      await this.#tell(job, { outcome: "Ended", reason: worked.ok ? null : worked.error.reason })
    } catch (error) {
      if (signal.aborted) return job.ending ? await this.#tell(job, job.ending) : undefined
      await this.#tell(job, { outcome: "Failed", reason: "Workbench couldn't run the agent." })
      throw error
    }
  }

  async #tell({ source, account, start: { startId } }: ClaimedWork, ending: StartEnding): Promise<void> {
    this.#endings.set(startId, ending)
    const heard = await source.end(startId, ending, account, this.#isLeaving ? AbortSignal.timeout(LEAVING_MS) : new AbortController().signal)
    if (heard.ok) this.#endings.delete(startId)
  }
}
