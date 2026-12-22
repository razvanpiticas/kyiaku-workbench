import { randomUUID } from "node:crypto"

import type { Claim, Contact, ContactAnswer, EndStart, RefusalReason, RunnerRoutine, SetRunner, Started } from "@workbench/products"

import { nextTime } from "./next-time.ts"

/** A routine as a person set it up in the product, and what became of it. */
export interface FakeRoutine {
  readonly project: string
  readonly name: string
  readonly schedule: string
  readonly timeZone: string
  readonly isEnabled: boolean
  readonly agentName?: string
  readonly paidServices?: readonly string[]
  /** What its agent is told to do. */
  readonly instructions?: string
  /** The computer that runs it already. */
  readonly runner?: Runner
  readonly current?: RunnerRoutine["current"]
  readonly last?: RunnerRoutine["last"]
}

type Runner = NonNullable<RunnerRoutine["runner"]>

interface Person {
  readonly id: string
  readonly name: string
}

/** What the product holds beside the routine's own text. */
interface Standing {
  readonly isOn: boolean
  readonly runner: Runner | null
  /** No scheduled time before this moment counts. */
  readonly since: Date
}

/** One start of a routine, with the one run it opens. */
export interface FakeStart {
  readonly id: string
  readonly runId: string
  readonly routine: FakeRoutine
  readonly claim: Claim
  readonly person: Person
  /** Whoever claims it again brings a new one. */
  key: string
  state: "Claimed" | "Running" | "WaitingForYou" | "Completed" | "Failed" | "Stopped"
  /** Since when it is in this state. */
  at: Date
  /** What the agent wrote at the end of its run. */
  report?: string
  reason?: string
  endedBy?: string
}

const START_WINDOW_MS = 15 * 60_000
const OPEN: readonly FakeStart["state"][] = ["Claimed", "Running"]

export interface RunnerAnswer {
  readonly status: number
  readonly body: unknown
}

/** The id of a fake routine or project, by its place in the list. */
export const placeId = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`

/** Another member's computer, for a routine that runs elsewhere. */
export const DESKTOP_2: Runner = {
  computerId: "0199f0d0-0000-7000-8000-0000000000c2", computerName: "DESKTOP-2", kind: "Workbench", agent: "claude-code",
  account: { id: "0b8e7d52-6a1f-4c43-8f0a-3f1d2c9b4e75", name: "other@example.test" }, lastContactUtc: "2026-12-22T06:08:00Z", pausedSinceUtc: null,
}

/**
 * A product's side of the routine-runner contract, by the rules of `routine-runner-v1.json`: it decides which computer
 * runs a routine, works out when it is due, and holds one start for each time.
 */
export class ProductRunner {
  /** The product's clock. */
  now: () => Date = () => new Date()
  /** False for a member who may only read the projects. */
  canManage = true
  /** The version it says. Without one the server is older than the contract and has no such address. */
  contract: number | undefined = 1
  /** Every change is made, and its answer gets lost on the way. */
  losesAnswers = false
  /** Every start of every routine, the earliest first. */
  readonly starts: FakeStart[] = []
  readonly #label: string
  readonly #origin: string
  readonly #routines: () => readonly FakeRoutine[]
  /** By the routine itself, so a product that is set up anew starts over. */
  readonly #standings = new WeakMap<FakeRoutine, Standing>()

  constructor(label: string, origin: string, routines: () => readonly FakeRoutine[]) {
    this.#label = label
    this.#origin = origin
    this.#routines = routines
  }

  /** What the product holds about a routine now. */
  standing(name: string): Pick<Standing, "isOn" | "runner"> {
    const routine = this.#routines().find(candidate => candidate.name === name)
    if (!routine) throw new Error(`${this.#label} has no routine ${name}`)
    const { isOn, runner } = this.#standingOf(routine)
    return { isOn, runner }
  }

  /** Somebody turned it on for this computer, or off with nothing in its place. */
  runOn(name: string, runner: Runner | null): void {
    const routine = this.#routines().find(candidate => candidate.name === name)
    if (routine) this.#standings.set(routine, { isOn: runner !== null, runner, since: this.now() })
  }

  /** The agent ends its run, as the product's own tool does. */
  endRun({ runId, outcome, summary, reason }: { readonly runId?: string, readonly outcome?: string, readonly summary?: string, readonly reason?: string }): { value: unknown, isError: boolean } {
    const start = this.starts.find(candidate => candidate.runId === runId)
    if (start?.state !== "Running") return { value: { code: "CONFLICT", message: `Run ${runId} is not running` }, isError: true }
    if (outcome === "Failed") this.#close(start, "Failed", { reason: reason ?? "It didn't say why." })
    else this.#close(start, "Completed", { report: summary ?? "" })
    return { value: { runId, status: start.state }, isError: false }
  }

  /** A member stops the run on the product's own page. */
  stopRun(name: string, by: string): void {
    const start = this.starts.findLast(({ routine }) => routine.name === name)
    if (start) this.#close(start, "Stopped", { endedBy: by })
  }

  /** Answers a request below the address of the contract. Nothing comes back for one whose answer is lost. */
  answer(method: string, path: string, body: string, person: Person): RunnerAnswer | undefined {
    if (this.contract === undefined) return { status: 404, body: null }
    if (method === "GET" && path === "routines") {
      return { status: 200, body: { contract: this.contract, nowUtc: this.now().toISOString(), routines: this.#routines().map((_routine, index) => this.#row(index)) } }
    }
    if (method === "POST") {
      const answer = this.#post(path, JSON.parse(body), person)
      return this.losesAnswers ? undefined : answer
    }
    const id = /^routines\/([^/]+)\/runner$/.exec(path)?.[1]
    const index = this.#routines().findIndex((_routine, place) => placeId(place) === id)
    const routine = this.#routines()[index]
    if (!routine || (method !== "PUT" && method !== "DELETE")) return { status: 404, body: null }
    if (!this.canManage) return { status: 403, body: null }
    const refusal = method === "PUT" ? this.#set(routine, JSON.parse(body) as SetRunner, person) : this.#clear(routine)
    if (this.losesAnswers) return undefined
    return refusal ?? { status: 200, body: this.#row(index) }
  }

  #set(routine: FakeRoutine, { computerId, computerName, agent, replaces }: SetRunner, account: Person): RunnerAnswer | undefined {
    const { isOn, runner, since } = this.#standingOf(routine)
    const staysHere = runner?.kind === "Workbench" && runner.computerId === computerId
    if (isOn && runner && !staysHere && runner.computerId !== replaces) return this.#refuse("RunsElsewhere", `This routine runs on ${runner.computerName}.`, { computerName: runner.computerName })
    this.#standings.set(routine, { isOn: true, runner: {
      computerId, computerName, agent, account, kind: "Workbench", lastContactUtc: this.now().toISOString(), pausedSinceUtc: null,
    }, since: isOn && staysHere ? since : this.now() })
    return undefined
  }

  #clear(routine: FakeRoutine): undefined {
    this.#standings.set(routine, { isOn: false, runner: null, since: this.now() })
  }

  /** What a computer asks while it runs routines. */
  #post(path: string, body: unknown, person: Person): RunnerAnswer {
    if (path === "contact") return { status: 200, body: this.#contact(body as Contact, person) }
    const [, group, id, step] = /^(routines|starts)\/([^/]+)\/(starts|begin|end)$/.exec(path) ?? []
    if (group === "routines" && step === "starts") {
      const routine = this.#routines()[this.#routines().findIndex((_routine, place) => placeId(place) === id)]
      return routine ? this.#claim(routine, body as Claim, person) : { status: 404, body: null }
    }
    const start = this.starts.find(candidate => candidate.id === id && candidate.person.id === person.id)
    if (!start) return { status: 404, body: null }
    if (step === "begin") {
      if (start.key !== (body as { key: string }).key || !OPEN.includes(start.state)) return this.#refuse("AlreadyBegun", "This start already began.")
      Object.assign(start, { state: "Running", at: this.now() })
      return { status: 204, body: null }
    }
    const { outcome, reason } = body as EndStart
    if (OPEN.includes(start.state)) {
      if (outcome === "Stopped") this.#close(start, "Stopped", { endedBy: person.name })
      else this.#close(start, "Failed", { reason: reason ?? "The agent ended without a report. What it saved stays." })
    }
    return { status: 200, body: { state: start.state, reportUrl: this.#pageOf(start) } }
  }

  #contact({ computerId, computerName, isPaused, running }: Contact, person: Person): ContactAnswer {
    const now = this.now()
    const here = this.#routines().flatMap((routine, index) => {
      const { isOn, runner, since } = this.#standingOf(routine)
      if (runner?.kind !== "Workbench" || runner.computerId !== computerId || runner.account.id !== person.id) return []
      this.#standings.set(routine, { isOn, since, runner: { ...runner, computerName, lastContactUtc: now.toISOString(), pausedSinceUtc: isPaused ? runner.pausedSinceUtc ?? now.toISOString() : null } })
      return isOn ? [{ routine, id: placeId(index), projectId: this.#projectOf(routine) }] : []
    })
    const mine = this.starts.filter(({ claim, person: { id } }) => claim.computerId === computerId && id === person.id)
    return {
      contract: 1,
      nowUtc: now.toISOString(),
      due: isPaused ? [] : here.flatMap(({ routine, id, projectId }) => {
        const time = this.#dueTime(routine)
        return time ? [{ routineId: id, projectId, kind: "Scheduled" as const, scheduledForUtc: time.toISOString(), name: routine.name }] : []
      }),
      next: here.flatMap(({ routine: { schedule, timeZone }, id }) => {
        const next = nextTime(schedule, timeZone, now)
        return next ? [{ routineId: id, nextUtc: next.toISOString() }] : []
      }),
      open: mine.flatMap(({ id, routine, state }) => state === "Claimed" || state === "Running" ? [{ startId: id, routineId: placeId(this.#routines().indexOf(routine)), projectId: this.#projectOf(routine), state }] : []),
      stop: running.filter(id => !mine.some(start => start.id === id && (OPEN.includes(start.state) || start.state === "WaitingForYou" || start.state === "Completed"))),
    }
  }

  /** The time that may still start: the latest one, unless a start has it that began. */
  #dueTime(routine: FakeRoutine): Date | undefined {
    const now = this.now()
    let time: Date | undefined
    for (let after = new Date(Math.max(this.#standingOf(routine).since.getTime(), now.getTime() - START_WINDOW_MS)); ;) {
      const next = nextTime(routine.schedule, routine.timeZone, after)
      if (!next || next > now) break
      time = after = next
    }
    const start = this.#startOf(routine, time?.toISOString())
    return start && start.state !== "Claimed" ? undefined : time
  }

  #startOf(routine: FakeRoutine, scheduledForUtc: string | undefined): FakeStart | undefined {
    return this.starts.find(start => start.routine === routine && scheduledForUtc !== undefined && start.claim.scheduledForUtc === scheduledForUtc)
  }

  #claim(routine: FakeRoutine, claim: Claim, person: Person): RunnerAnswer {
    const { isOn, runner } = this.#standingOf(routine)
    const known = this.#startOf(routine, claim.scheduledForUtc ?? undefined)
    if (known && known.claim.computerId === claim.computerId && known.person.id === person.id && OPEN.includes(known.state)) {
      if (known.state === "Running" && known.key !== claim.key) return this.#refuse("AlreadyBegun", "This start already began.")
      known.key = claim.key
      return { status: 200, body: this.#started(known) }
    }
    if (!isOn) return this.#refuse("Off", "This routine is off.")
    if (runner && (runner.computerId !== claim.computerId || runner.account.id !== person.id)) return this.#refuse("RunsElsewhere", `This routine runs on ${runner.computerName}.`, { computerName: runner.computerName })
    if (known) return this.#refuse("TimeTaken", "This scheduled time already ran.")
    if (this.#dueTime(routine)?.toISOString() !== claim.scheduledForUtc) return this.#refuse("NothingDue", "No scheduled time of this routine is due now.")
    const held = this.starts.find(start => start.routine === routine && OPEN.includes(start.state))
    if (held) return this.#refuse("AlreadyRunning", `${routine.name} is already running on ${held.claim.computerName}.`, { computerName: held.claim.computerName })
    if (routine.agentName !== undefined && this.starts.some(start => start.routine.agentName === routine.agentName && OPEN.includes(start.state))) {
      return this.#refuse("AgentBusy", `${routine.agentName} is working on another run.`, { agentName: routine.agentName })
    }
    const start: FakeStart = { id: randomUUID(), runId: randomUUID(), routine, claim, person, key: claim.key, state: "Claimed", at: this.now() }
    this.starts.push(start)
    return { status: 201, body: this.#started(start) }
  }

  #started(start: FakeStart): Started {
    const { id, runId, routine, claim } = start
    return {
      startId: id, state: "Claimed", runId, runUrl: this.#pageOf(start), paidServices: [...routine.paidServices ?? []],
      instructions: [
        `You run the routine "${routine.name}" on the project "${routine.project}" (projectId ${this.#projectOf(routine)}) in ${this.#label}. It started on its schedule on ${claim.computerName}. Nobody is watching.`,
        `1. The run is open: runId ${runId}. Send it on every write. Don't open another run for the routine itself.`,
        "2. The routine names no agent, so boot none.",
        "3. Then do what the instructions below say, and nothing else.",
        "4. Ask nobody here.",
        "5. Call a paid service only if the instructions name it. Say in the report what you left out for that reason.",
        "6. End with end_run: Completed with the report as its summary, or Failed with the reason.",
        "Instructions:",
        routine.instructions ?? "Report that everything is in order.",
      ].join("\n"),
    }
  }

  #close(start: FakeStart, state: "Completed" | "Failed" | "Stopped", rest: Pick<FakeStart, "report" | "reason" | "endedBy">): void {
    Object.assign(start, { state, at: this.now(), ...rest })
  }

  #pageOf({ runId }: FakeStart): string {
    return `${this.#origin}/dashboard/runs?runId=${runId}`
  }

  #projectOf({ project }: FakeRoutine): string {
    return placeId([...new Set(this.#routines().map(other => other.project))].indexOf(project))
  }

  #refuse(reason: RefusalReason, detail: string, values: object = {}): RunnerAnswer {
    return { status: 409, body: { type: `urn:${this.#label.toLowerCase()}:service:problem:routine-refusal`, title: "The routine can't start or move", status: 409, detail, reason, ...values } }
  }

  #standingOf(routine: FakeRoutine): Standing {
    const known = this.#standings.get(routine) ?? { isOn: routine.isEnabled, runner: routine.runner ?? null, since: this.now() }
    this.#standings.set(routine, known)
    return known
  }

  /** What the routine does now, or what came of it last. A test may give either itself. */
  #doing(routine: FakeRoutine): Pick<RunnerRoutine, "current" | "last"> {
    const { current = null, last = null } = routine
    const start = this.starts.findLast(candidate => candidate.routine === routine)
    if (!start) return { current, last }
    const { id: startId, claim: { kind, computerName }, person, state, at, reason = null, endedBy = null } = start
    const url = this.#pageOf(start)
    if (state === "Claimed" || state === "Running" || state === "WaitingForYou") {
      return { last, current: { startId, kind, state, sinceUtc: at.toISOString(), waitsFor: null, computerName, startedBy: person.name, url } }
    }
    return { current, last: { startId, kind, state, reason, atUtc: at.toISOString(), endedBy, url } }
  }

  #row(index: number): RunnerRoutine {
    const routine = this.#routines()[index]
    if (!routine) throw new Error(`${this.#label} has no routine ${index}`)
    const { project, name, schedule, timeZone, agentName = null, paidServices = [] } = routine
    const { isOn, runner } = this.#standingOf(routine)
    return {
      id: placeId(index), projectId: this.#projectOf(routine), scope: project, name, schedule, timeZone,
      isOn, runner, canManage: this.canManage, agentName, paidServices: [...paidServices],
      reportsTo: `the inbox of ${project} in ${this.#label}`,
      nextUtc: nextTime(schedule, timeZone, this.now())?.toISOString() ?? null, hasNoProjects: false, ...this.#doing(routine),
    }
  }
}
