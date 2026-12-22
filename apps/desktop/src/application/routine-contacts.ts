import type { Agent } from "@workbench/contracts"

import { onThisClock } from "../domain/wake.ts"
import { needsSignIn, type ProductAnswer } from "./product-answer.ts"
import { isDutyOf, relisted, type BookedRoutines, type NotStarted, type RoutineBook, type RoutineReading } from "./routine-book.ts"
import type { ClaimedStart, RoutineJobs, StartHolder } from "./routine-jobs.ts"
import { runsHere, type ProductRoutine, type ThisComputer } from "./routine-rows.ts"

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

export interface StartClaim {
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
  /** Only the product's administrators have it, so an account that it refuses is none any more. */
  readonly adminOnly: boolean
  list(signal: AbortSignal): Promise<ProductAnswer<RoutineReading>>
  contact(contact: ComputerContact, account: string, signal: AbortSignal): Promise<ProductAnswer<ContactAnswer>>
  claim(routine: string, claim: StartClaim, account: string, signal: AbortSignal): Promise<ProductAnswer<ClaimedStart>>
}

/** The routines of one source that this computer runs as one account. None, while only a Run now is at work there. */
export interface Here {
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

/** A start that is due here, with the account and the agent that it works as. */
export interface Due extends DueStart {
  readonly source: StartSource
  readonly account: string
  readonly agent: Agent
}

interface RoutineContactsDependencies {
  readonly computer: ThisComputer
  /** This Workbench's own. */
  readonly version: string
  readonly sources: readonly StartSource[]
  readonly book: RoutineBook
  readonly jobs: Pick<RoutineJobs, "all" | "scheduled" | "drop" | "endingOf" | "cutOff">
  /** Background routines are off on this computer. */
  readonly isPaused: () => boolean
  readonly now: () => Date
  /** Ends every request once Workbench leaves. */
  readonly signal: AbortSignal
  /** The book says something else than before. */
  readonly changed: () => void
  readonly failed: (step: "keeping", error: unknown) => void
}

/**
 * What this computer and the products tell each other about the routines that run here: what is at work and what waits,
 * then what is due and what has to stop. It keeps the book right, and in it the times that came while nobody was signed in.
 */
export class RoutineContacts {
  readonly #deps: RoutineContactsDependencies
  /** The next times of each account's routines. */
  readonly #next = new Map<string, readonly NextTime[]>()
  /** The products that couldn't be asked, because the account of a routine isn't signed in there. */
  readonly #signedOut = new Set<string>()

  constructor(deps: RoutineContactsDependencies) {
    this.#deps = deps
  }

  /**
   * What runs on this computer, on or off, as the products said last, and what is at work here. A routine keeps the
   * account that turned it on.
   */
  here(): Here[] {
    const { sources, book, computer, jobs } = this.#deps
    const booked = book.read()
    return sources.flatMap(source => {
      const own = booked.get(source.id)?.routines.filter(routine => runsHere(routine, computer)) ?? []
      const accounts = new Set([
        ...own.flatMap(({ runner }) => runner ? [runner.account.id] : []),
        ...jobs.all.filter(job => job.source.id === source.id).map(({ account }) => account),
      ])
      return [...accounts].map(account => ({ source, account, routines: own.filter(({ runner }) => runner?.account.id === account) }))
    })
  }

  /** Asks every product at once what is due here, and says what waits already. Nothing comes back from one that can't be asked. */
  ask(here: readonly Here[], waiting: readonly Due[]): Promise<(Due[] | undefined)[]> {
    this.#signedOut.clear()
    return Promise.all(here.map(routines => this.#contact(routines, waiting)))
  }

  /** True when the product couldn't be asked, because the account of a routine isn't signed in there. */
  isSignedOut(product: string): boolean {
    return this.#signedOut.has(product)
  }

  /** When something is due next by this computer's clock, in no order. */
  get nextTimes(): readonly Date[] {
    return [...this.#next.values()].flat().map(({ at }) => at)
  }

  async #contact(here: Here, waiting: readonly Due[]): Promise<Due[] | undefined> {
    const { computer, version, isPaused, now, jobs, signal } = this.#deps
    const { source, account, routines } = here
    const key = `${source.id}/${account}`
    const isOwn = (work: { readonly source: StartHolder, readonly account: string }) => work.source === source && work.account === account
    const atWork = jobs.all.filter(isOwn)
    const answer = await source.contact({
      computerId: computer.id, computerName: computer.name, workbenchVersion: version, isPaused: isPaused(),
      running: atWork.map(({ start: { startId } }) => startId),
      waiting: this.#inLine(waiting.filter(isOwn)),
      notStarted: this.#notStarted(here),
    }, account, signal)
    if (!answer.ok) {
      if (source.adminOnly && answer.error.code === "denied") {
        for (const { start: { startId } } of atWork) jobs.drop(startId)
        await this.#forget(here, key)
        return []
      }
      const times = this.#next.get(key) ?? routines.flatMap(({ id, isOn, nextUtc }) => isOn && nextUtc !== null ? [{ routineId: id, utc: nextUtc, at: new Date(nextUtc) }] : [])
      this.#next.set(key, times)
      if (needsSignIn(answer)) await this.#noteMissed(here, times)
      return undefined
    }
    const { nowUtc, due, next, open, stop } = answer.value
    this.#next.set(key, next.map(({ routineId, nextUtc }) => ({ routineId, utc: nextUtc, at: onThisClock(new Date(nextUtc), new Date(nowUtc), now()) })))
    for (const startId of stop) jobs.drop(startId)
    for (const { startId, state } of open.filter(({ startId }) => !jobs.all.some(({ start }) => start.startId === startId))) {
      // Its agent ended with the Workbench that started it, or the product never heard how it ended.
      const ending = jobs.endingOf(startId) ?? (state === "Running" ? jobs.cutOff : undefined)
      if (ending) await source.end(startId, ending, account, signal)
    }
    await this.#bringUpToDate(here, next)
    if (this.#notStarted(here).length > 0) {
      await this.#book(source, booked => ({ ...booked, notStarted: booked.notStarted.filter(({ routineId }) => !routines.some(({ id }) => id === routineId)) }))
      this.#deps.changed()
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
    this.#deps.changed()
  }

  /** The account isn't an administrator any more: nothing of this source runs here as it, and the page takes the rows away. */
  async #forget({ source, routines }: Here, key: string): Promise<void> {
    const isGone = (routine: string) => routines.some(({ id }) => id === routine)
    this.#next.delete(key)
    await this.#book(source, booked => ({
      ...booked, routines: booked.routines.filter(({ id }) => !isGone(id)), notStarted: booked.notStarted.filter(({ routineId }) => !isGone(routineId)),
    }))
    this.#deps.changed()
  }

  /** The products say in the rows of what waits what it waits for. */
  #inLine(waiting: readonly Due[]): ComputerContact["waiting"] {
    const first = this.#deps.jobs.scheduled
    if (!first) return []
    return waiting.map(({ routineId, projectId, scheduledForUtc }) => ({ routineId, projectId, scheduledForUtc, forRoutine: first.name }))
  }

  /**
   * Reads the routines again when the product runs others here than the book says, because somebody changed that
   * elsewhere, or when it just heard that nothing starts here, or that something does again. Otherwise only their next
   * times are kept, for a start that can't ask.
   */
  async #bringUpToDate({ source, account, routines }: Here, next: readonly { readonly routineId: string, readonly nextUtc: string }[]): Promise<void> {
    const { computer, isPaused, signal } = this.#deps
    const times = new Map(next.map(({ routineId, nextUtc }) => [routineId, nextUtc]))
    const booked = routines.filter(routine => isDutyOf(routine, computer) && routine.nextUtc !== null)
    const wasPaused = routines.some(({ runner }) => runner?.pausedSinceUtc != null)
    if (booked.length !== times.size || booked.some(({ id }) => !times.has(id)) || routines.length > 0 && wasPaused !== isPaused()) {
      const list = await source.list(signal)
      if (!list.ok || list.value.account.id !== account) return
      await this.#book(source, before => relisted(before, list.value, computer))
      this.#deps.changed()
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
}
