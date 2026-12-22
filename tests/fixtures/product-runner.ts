import type { RunnerRoutine, SetRunner } from "@workbench/products"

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
}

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
 * runs a routine, and works out when it is due.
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
  readonly #label: string
  readonly #routines: () => readonly FakeRoutine[]
  /** By the routine itself, so a product that is set up anew starts over. */
  readonly #standings = new WeakMap<FakeRoutine, Standing>()

  constructor(label: string, routines: () => readonly FakeRoutine[]) {
    this.#label = label
    this.#routines = routines
  }

  /** What the product holds about a routine now. */
  standing(name: string): Standing {
    const routine = this.#routines().find(candidate => candidate.name === name)
    if (!routine) throw new Error(`${this.#label} has no routine ${name}`)
    return this.#standingOf(routine)
  }

  /** Somebody turned it on for this computer, or off with nothing in its place. */
  runOn(name: string, runner: Runner | null): void {
    const routine = this.#routines().find(candidate => candidate.name === name)
    if (routine) this.#standings.set(routine, { isOn: runner !== null, runner })
  }

  /** Answers a request below the address of the contract. Nothing comes back for one whose answer is lost. */
  answer(method: string, path: string, body: string, person: Person): RunnerAnswer | undefined {
    if (this.contract === undefined) return { status: 404, body: null }
    if (method === "GET" && path === "routines") {
      return { status: 200, body: { contract: this.contract, nowUtc: this.now().toISOString(), routines: this.#routines().map((_routine, index) => this.#row(index)) } }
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
    const { isOn, runner } = this.#standingOf(routine)
    const staysHere = runner?.kind === "Workbench" && runner.computerId === computerId
    if (isOn && runner && !staysHere && runner.computerId !== replaces) return this.#refuse("RunsElsewhere", `This routine runs on ${runner.computerName}.`, { computerName: runner.computerName })
    this.#standings.set(routine, { isOn: true, runner: {
      computerId, computerName, agent, account, kind: "Workbench", lastContactUtc: this.now().toISOString(), pausedSinceUtc: null,
    } })
    return undefined
  }

  #clear(routine: FakeRoutine): undefined {
    this.#standings.set(routine, { isOn: false, runner: null })
  }

  #refuse(reason: string, detail: string, values: object): RunnerAnswer {
    return { status: 409, body: { type: `urn:${this.#label.toLowerCase()}:service:problem:routine-refusal`, title: "The routine can't start or move", status: 409, detail, reason, ...values } }
  }

  #standingOf(routine: FakeRoutine): Standing {
    return this.#standings.get(routine) ?? { isOn: routine.isEnabled, runner: routine.runner ?? null }
  }

  #row(index: number): RunnerRoutine {
    const routine = this.#routines()[index]
    if (!routine) throw new Error(`${this.#label} has no routine ${index}`)
    const { project, name, schedule, timeZone, agentName = null, paidServices = [], current = null, last = null } = routine
    const projects = [...new Set(this.#routines().map(other => other.project))]
    return {
      id: placeId(index), projectId: placeId(projects.indexOf(project)), scope: project, name, schedule, timeZone,
      ...this.#standingOf(routine), canManage: this.canManage, agentName, paidServices: [...paidServices],
      reportsTo: `the inbox of ${project} in ${this.#label}`,
      nextUtc: nextTime(schedule, timeZone, this.now())?.toISOString() ?? null, hasNoProjects: false, current, last,
    }
  }
}
