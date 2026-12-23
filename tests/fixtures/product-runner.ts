import { randomUUID } from "node:crypto"

import type { Claim, Contact, ContactAnswer, EndStart, RefusalReason, RunnerRoutine, SetRunner, Started } from "@workbench/products"

import { nextTime } from "./next-time.ts"

/** A routine as a person set it up in the product, and what became of it. */
export interface FakeRoutine {
  /** What it works on by name. Missing for one that belongs to no project. */
  readonly project?: string
  /** The projects switched on for a routine of the whole account, whose `project` is what its row calls them. */
  readonly onProjects?: readonly string[]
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
/** A project by name. None, for a routine that belongs to no project. */
type Project = string | undefined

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

/** One start of a routine, with the one run it opens. A scheduled time that waits, or that nothing ran, is one too. */
export interface FakeStart {
  readonly id: string
  readonly runId: string
  readonly routine: FakeRoutine
  /** The project it works on. */
  readonly project: Project
  /** Who asked for it, or who should have. */
  claim: Claim
  readonly person: Person
  /** Whoever claims it again brings a new one. */
  key: string
  state: "Waiting" | "Claimed" | "Running" | "WaitingForYou" | "Completed" | "Failed" | "Stopped" | "Missed"
  waitsFor?: NonNullable<NonNullable<RunnerRoutine["current"]>["waitsFor"]>
  /** What its agent asked a person, for as long as nobody answered. */
  question?: string
  /** When its computer last said that it works on it. */
  renewed: Date
  /** A later start made up for this missed time. */
  isCovered?: boolean
  /** Since when it is in this state. */
  at: Date
  /** What the agent wrote at the end of its run. */
  report?: string
  reason?: string
  endedBy?: string
}

const START_WINDOW_MS = 15 * 60_000
const RENEWAL_LOST_MS = 10 * 60_000
const OPEN: readonly FakeStart["state"][] = ["Claimed", "Running"]
const NOT_AVAILABLE = "Computer was not available"
/** What a routine does now, the most telling first. In every other state a start is over. */
const NOW: readonly FakeStart["state"][] = ["Running", "Claimed", "WaitingForYou", "Waiting"]

export interface RunnerAnswer {
  readonly status: number
  readonly body: unknown
}

/** The id of a fake routine or project, by its place in the list. */
export const placeId = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`

/** What a routine works on at its times: its own project, or the ones switched on for an account's. */
const projectsOf = ({ project, onProjects }: FakeRoutine): readonly Project[] => onProjects ?? [project]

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
  /** What the product says to every change of an organisation whose plan ended. It still answers every reading. */
  readOnly: string | undefined
  /** The version it says. Without one the server is older than the contract and has no such address. */
  contract: number | undefined = 1
  /** The next change whose address matches is made, and its answer gets lost on the way. */
  losesAnswer: RegExp | undefined
  /** The agents that work on a run of somebody else, by name. */
  readonly busy = new Set<string>()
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

  /** The agent asks a person what it may not decide, and puts its run down. */
  askPerson({ runId, title }: { readonly runId?: string, readonly title?: string | null }): { value: unknown, isError: boolean } {
    const start = this.starts.find(candidate => candidate.runId === runId)
    if (start?.state !== "Running") return { value: { code: "CONFLICT", message: `Run ${runId} is not running` }, isError: true }
    const question = randomUUID()
    Object.assign(start, { question, state: "WaitingForYou", at: this.now() })
    return { value: { id: question, title }, isError: false }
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
      for (const routine of this.#routines()) this.#settle(routine)
      return { status: 200, body: { contract: this.contract, nowUtc: this.now().toISOString(), routines: this.#routines().map((_routine, index) => this.#row(index)) } }
    }
    if (this.readOnly) return { status: 403, body: { title: "Your organisation is in read-only mode", detail: this.readOnly } }
    if (method === "POST") {
      const answer = this.#post(path, JSON.parse(body), person)
      return this.#isLost(path) ? undefined : answer
    }
    const id = /^routines\/([^/]+)\/runner$/.exec(path)?.[1]
    const index = this.#routines().findIndex((_routine, place) => placeId(place) === id)
    const routine = this.#routines()[index]
    if (!routine || (method !== "PUT" && method !== "DELETE")) return { status: 404, body: null }
    if (!this.canManage) return { status: 403, body: null }
    const refusal = method === "PUT" ? this.#set(routine, JSON.parse(body) as SetRunner, person) : this.#clear(routine)
    if (this.#isLost(path)) return undefined
    return refusal ?? { status: 200, body: this.#row(index) }
  }

  #isLost(path: string): boolean {
    if (!this.losesAnswer?.test(path)) return false
    this.losesAnswer = undefined
    return true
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

  #contact({ computerId, computerName, isPaused, running, waiting, notStarted }: Contact, person: Person): ContactAnswer {
    const now = this.now()
    for (const start of this.starts) if (running.includes(start.id)) start.renewed = now
    const here = this.#routines().flatMap((routine, index) => {
      const { isOn, runner, since } = this.#standingOf(routine)
      if (runner?.kind !== "Workbench" || runner.computerId !== computerId || runner.account.id !== person.id) return []
      this.#settle(routine, notStarted.filter(({ routineId }) => routineId === placeId(index)))
      for (const project of projectsOf(routine)) {
        const queued = waiting.find(({ routineId, projectId }) => routineId === placeId(index) && projectId === this.#idOf(project))
        if (queued?.scheduledForUtc) this.#wait(routine, project, queued.scheduledForUtc, { reason: "Queue", name: queued.forRoutine })
      }
      this.#standings.set(routine, { isOn, since, runner: { ...runner, computerName, lastContactUtc: now.toISOString(), pausedSinceUtc: isPaused ? runner.pausedSinceUtc ?? now.toISOString() : null } })
      return isOn ? [{ routine, id: placeId(index) }] : []
    })
    const mine = this.starts.filter(({ claim, person: { id } }) => claim.computerId === computerId && id === person.id)
    return {
      contract: 1,
      nowUtc: now.toISOString(),
      due: isPaused ? [] : here.flatMap(({ routine, id }) => projectsOf(routine).flatMap(project => {
        const due = this.#dueOf(routine, project)
        return due ? [{ routineId: id, projectId: this.#idOf(project), ...due, name: routine.name }] : []
      })),
      next: here.flatMap(({ routine, id }) => {
        const next = projectsOf(routine).length > 0 ? nextTime(routine.schedule, routine.timeZone, now) : undefined
        return next ? [{ routineId: id, nextUtc: next.toISOString() }] : []
      }),
      open: mine.flatMap(({ id, routine, project, state }) => state === "Claimed" || state === "Running" ? [{ startId: id, routineId: placeId(this.#routines().indexOf(routine)), projectId: this.#idOf(project), state }] : []),
      stop: running.filter(id => !mine.some(start => start.id === id && (OPEN.includes(start.state) || start.state === "WaitingForYou" || start.state === "Completed"))),
    }
  }

  /** What a computer may start on one project of a routine that is on: a time that is current or waits, else one catch-up for all that were missed. */
  #dueOf(routine: FakeRoutine, project: Project): Pick<Claim, "scheduledForUtc"> & { readonly kind: "Scheduled" | "CatchUp" } | undefined {
    const own = this.starts.filter(start => start.routine === routine && start.project === project)
    const held = own.find(({ state, claim }) => state === "Claimed" && claim.kind !== "RunNow" || state === "Waiting" && claim.scheduledForUtc !== null)
    if (held) return { kind: held.claim.kind === "CatchUp" ? "CatchUp" : "Scheduled", scheduledForUtc: held.claim.scheduledForUtc }
    const time = this.#timesOf(routine).at(-1)
    if (time && this.now().getTime() - time.getTime() < START_WINDOW_MS && !this.#startOf(routine, project, time.toISOString())) return { kind: "Scheduled", scheduledForUtc: time.toISOString() }
    return own.some(({ state, isCovered }) => state === "Missed" && !isCovered) ? { kind: "CatchUp", scheduledForUtc: null } : undefined
  }

  /** Every scheduled time since the routine runs on its computer. */
  #timesOf(routine: FakeRoutine): Date[] {
    const times: Date[] = []
    for (let after = this.#standingOf(routine).since; ;) {
      const next = nextTime(routine.schedule, routine.timeZone, after)
      if (!next || next > this.now()) return times
      times.push(next)
      after = next
    }
  }

  /**
   * Gives up the start of a computer that went silent, and records every time that nothing ran, as the product does by
   * itself each minute. What a computer says about a time replaces that it was not available, also for the ones after it.
   */
  #settle(routine: FakeRoutine, told: Contact["notStarted"] = []): void {
    const now = this.now()
    for (const start of this.starts) {
      if (start.routine === routine && OPEN.includes(start.state) && now.getTime() - start.renewed.getTime() >= RENEWAL_LOST_MS) {
        this.#close(start, "Failed", { reason: `${start.claim.computerName} stopped answering. What it had saved stays.` })
      }
    }
    const { isOn, runner } = this.#standingOf(routine)
    if (!isOn || !runner) return
    const times = this.#timesOf(routine)
    for (const [index, time] of times.entries()) for (const project of projectsOf(routine)) {
      const isLatest = index === times.length - 1
      const known = this.#startOf(routine, project, time.toISOString())
      if (known ? known.state === "Waiting" && !isLatest : !isLatest || now.getTime() - time.getTime() >= START_WINDOW_MS) {
        const missed = known ?? this.#record(routine, project, time.toISOString(), runner)
        this.#close(missed, "Missed", { reason: missed.waitsFor ? missedAfter(missed.waitsFor) : NOT_AVAILABLE })
      }
      const start = this.#startOf(routine, project, time.toISOString())
      if (start?.reason === NOT_AVAILABLE && told.some(({ projectId, scheduledForUtc }) => (projectId === null || projectId === this.#idOf(project)) && Date.parse(scheduledForUtc) <= time.getTime())) start.reason = `Nobody was signed in to ${this.#label} on ${runner.computerName}`
      if (isLatest && !start && this.#heldBy(routine, project)) this.#wait(routine, project, time.toISOString(), { reason: "StillRunning", name: routine.name })
    }
  }

  /** A time that is due and can't start yet. */
  #wait(routine: FakeRoutine, project: Project, scheduledForUtc: string, waitsFor: NonNullable<FakeStart["waitsFor"]>): void {
    const { runner } = this.#standingOf(routine)
    const start = this.#startOf(routine, project, scheduledForUtc) ?? (runner && this.#record(routine, project, scheduledForUtc, runner))
    if (start?.state === "Waiting") start.waitsFor = waitsFor
  }

  /** The row of a scheduled time that nobody has yet. */
  #record(routine: FakeRoutine, project: Project, scheduledForUtc: string, { computerId, computerName, agent, account }: Runner): FakeStart {
    const key = randomUUID()
    const start: FakeStart = {
      id: randomUUID(), runId: randomUUID(), routine, project, person: account, key, state: "Waiting", at: this.now(), renewed: this.now(),
      claim: { key, kind: "Scheduled", projectId: this.#idOf(project), scheduledForUtc, computerId, computerName, agent: agent ?? "claude-code" },
    }
    this.starts.push(start)
    return start
  }

  #heldBy(routine: FakeRoutine, project: Project): FakeStart | undefined {
    return this.starts.find(start => start.routine === routine && start.project === project && OPEN.includes(start.state))
  }

  #startOf(routine: FakeRoutine, project: Project, scheduledForUtc: string | undefined): FakeStart | undefined {
    return this.starts.find(start => start.routine === routine && start.project === project && scheduledForUtc !== undefined && start.claim.scheduledForUtc === scheduledForUtc)
  }

  /** On or off, on whatever computer it runs. While something is in its way it leaves no row. */
  #runNow(routine: FakeRoutine, project: Project, claim: Claim, person: Person): RunnerAnswer {
    const known = this.starts.find(({ key }) => key === claim.key)
    if (known) return { status: 200, body: this.#started(known) }
    const held = this.#heldBy(routine, project)
    if (held) return this.#refuse("AlreadyRunning", `${routine.name} is already running on ${held.claim.computerName}.`, { computerName: held.claim.computerName })
    if (this.#isBusy(routine)) return this.#refuseBusy(routine)
    const start: FakeStart = { id: randomUUID(), runId: randomUUID(), routine, project, claim, person, key: claim.key, state: "Claimed", at: this.now(), renewed: this.now() }
    this.starts.push(start)
    return { status: 201, body: this.#started(start) }
  }

  #isBusy({ agentName }: FakeRoutine): boolean {
    return agentName !== undefined && (this.busy.has(agentName) || this.starts.some(start => start.routine.agentName === agentName && OPEN.includes(start.state)))
  }

  #refuseBusy({ agentName = "" }: FakeRoutine): RunnerAnswer {
    return this.#refuse("AgentBusy", `${agentName} is working on another run.`, { agentName })
  }

  #claim(routine: FakeRoutine, claim: Claim, person: Person): RunnerAnswer {
    const place = projectsOf(routine).findIndex(name => this.#idOf(name) === claim.projectId)
    if (place < 0) return { status: 404, body: null }
    const project = projectsOf(routine)[place]
    if (claim.kind === "RunNow") return this.#runNow(routine, project, claim, person)
    this.#settle(routine)
    const { isOn, runner } = this.#standingOf(routine)
    const known = claim.scheduledForUtc === null ? this.starts.find(start => start.routine === routine && start.project === project && start.claim.kind === claim.kind && OPEN.includes(start.state)) : this.#startOf(routine, project, claim.scheduledForUtc)
    if (known && known.claim.computerId === claim.computerId && known.person.id === person.id && OPEN.includes(known.state)) {
      if (known.state === "Running") return this.#refuse("AlreadyBegun", "This start already began.")
      known.key = claim.key
      return { status: 200, body: this.#started(known) }
    }
    if (!isOn) return this.#refuse("Off", "This routine is off.")
    if (runner && (runner.computerId !== claim.computerId || runner.account.id !== person.id)) return this.#refuse("RunsElsewhere", `This routine runs on ${runner.computerName}.`, { computerName: runner.computerName })
    if (known && known.state !== "Waiting" && known.state !== "Missed") return this.#refuse("TimeTaken", "This scheduled time already ran.")
    const due = this.#dueOf(routine, project)
    if (due?.kind !== claim.kind || due.scheduledForUtc !== claim.scheduledForUtc) return this.#refuse("NothingDue", "No scheduled time of this routine is due now.")
    const held = this.#heldBy(routine, project)
    if (held) return this.#refuse("AlreadyRunning", `${routine.name} is already running on ${held.claim.computerName}.`, { computerName: held.claim.computerName })
    if (this.#isBusy(routine)) {
      if (claim.scheduledForUtc !== null) this.#wait(routine, project, claim.scheduledForUtc, { reason: "AgentBusy", name: routine.agentName ?? "" })
      return this.#refuseBusy(routine)
    }
    const start: FakeStart = known ?? { id: randomUUID(), runId: randomUUID(), routine, project, claim, person, key: claim.key, state: "Claimed", at: this.now(), renewed: this.now() }
    if (!known) this.starts.push(start)
    Object.assign(start, { claim, key: claim.key, state: "Claimed", at: this.now(), renewed: this.now(), waitsFor: undefined })
    for (const missed of this.starts) if (missed.routine === routine && missed.project === project && missed.state === "Missed") missed.isCovered = true
    return { status: 201, body: this.#started(start) }
  }

  #started(start: FakeStart): Started {
    const { id, runId, routine, project, claim, person } = start
    return {
      startId: id, state: "Claimed", runId, runUrl: this.#pageOf(start), paidServices: [...routine.paidServices ?? []],
      instructions: [
        `You run the routine "${routine.name}"${project === undefined ? "" : ` on the project "${project}" (projectId ${this.#idOf(project)})`} in ${this.#label}. ${howItStarted(claim, person)} Nobody is watching.`,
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

  #close(start: FakeStart, state: "Completed" | "Failed" | "Stopped" | "Missed", rest: Pick<FakeStart, "report" | "reason" | "endedBy">): void {
    Object.assign(start, { state, at: this.now(), ...rest })
  }

  #pageOf({ runId, question, state }: FakeStart): string {
    if (state === "WaitingForYou" && question !== undefined) return `${this.#origin}/dashboard/inbox?item=${question}`
    return `${this.#origin}/dashboard/runs?runId=${runId}`
  }

  /** The id of a project, by its place among those that the routines work on. */
  #idOf(project: Project): string | null {
    return project === undefined ? null : placeId([...new Set(this.#routines().flatMap(projectsOf))].indexOf(project))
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
    const own = this.starts.filter(start => start.routine === routine)
    const [first] = NOW.flatMap(state => own.filter(start => start.state === state))
    const latest = own.filter(({ state }) => !NOW.includes(state)).sort((one, other) => whenOf(one) - whenOf(other)).at(-1)
    return {
      current: first ? {
        startId: first.id, kind: first.claim.kind, state: first.state as "Running", sinceUtc: first.at.toISOString(), waitsFor: first.waitsFor ?? null,
        computerName: first.claim.computerName, startedBy: first.person.name, url: this.#pageOf(first),
      } : current,
      last: latest ? {
        startId: latest.id, kind: latest.claim.kind, state: latest.state as "Completed", reason: latest.reason ?? null, atUtc: new Date(whenOf(latest)).toISOString(),
        endedBy: latest.endedBy ?? null, url: latest.state === "Missed" ? null : this.#pageOf(latest),
      } : last,
    }
  }

  #row(index: number): RunnerRoutine {
    const routine = this.#routines()[index]
    if (!routine) throw new Error(`${this.#label} has no routine ${index}`)
    const { project, onProjects, name, schedule, timeZone, agentName = null, paidServices = [] } = routine
    const hasNoProjects = onProjects?.length === 0
    const { isOn, runner } = this.#standingOf(routine)
    return {
      id: placeId(index), projectId: onProjects ? null : this.#idOf(project), scope: project ?? null, name, schedule, timeZone,
      isOn, runner, canManage: this.canManage, agentName, paidServices: [...paidServices],
      reportsTo: project === undefined ? `Scans in ${this.#label}'s platform area` : `the inbox of ${onProjects ? "each project" : project} in ${this.#label}`,
      nextUtc: (hasNoProjects ? undefined : nextTime(schedule, timeZone, this.now()))?.toISOString() ?? null, hasNoProjects,
      ...(onProjects && !hasNoProjects && { projects: onProjects.map(name => ({ id: this.#idOf(name) ?? "", name })) }), ...this.#doing(routine),
    }
  }
}

function howItStarted({ kind, computerName }: Claim, { name }: Person): string {
  switch (kind) {
    case "Scheduled": return `It started on its schedule on ${computerName}.`
    case "CatchUp": return `It started on ${computerName} to catch up on the scheduled times it missed.`
    case "RunNow": return `${name} started it with Run now on ${computerName}.`
  }
}

/** A missed time counts when it passed, and not when somebody noticed. */
function whenOf({ state, claim: { scheduledForUtc }, at }: FakeStart): number {
  return state === "Missed" && scheduledForUtc !== null ? Date.parse(scheduledForUtc) : at.getTime()
}

/** Why a time that waited never came to its turn. */
function missedAfter({ reason, name }: NonNullable<FakeStart["waitsFor"]>): string {
  switch (reason) {
    case "AgentBusy": return `${name} was working on another run`
    case "StillRunning": return "The run before it was still going"
    case "Queue": return NOT_AVAILABLE
  }
}
