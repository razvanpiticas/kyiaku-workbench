import type { Agent, RoutineRow, RoutineState } from "@workbench/contracts"

/** A routine as its product tells it. */
export interface ProductRoutine {
  readonly id: string
  /** What it works on by name. Null for one that belongs to no project. */
  readonly scope: string | null
  readonly name: string
  readonly schedule: string
  readonly timeZone: string
  readonly isOn: boolean
  readonly canManage: boolean
  readonly paidServices: readonly string[]
  readonly reportsTo: string
  readonly nextUtc: string | null
  readonly hasNoProjects: boolean
  readonly runner: {
    readonly computerId: string
    readonly computerName: string
    readonly kind: "Workbench" | "Plugin"
    readonly agent: Agent | null
    readonly account: { readonly id: string, readonly name: string }
    readonly pausedSinceUtc: string | null
  } | null
  readonly current: {
    readonly kind: "Scheduled" | "CatchUp" | "RunNow" | "Session"
    readonly state: "Waiting" | "Claimed" | "Running" | "WaitingForYou"
    readonly sinceUtc: string
    readonly waitsFor: { readonly reason: "Queue" | "AgentBusy" | "StillRunning", readonly name: string } | null
    readonly computerName: string | null
    readonly startedBy: string
  } | null
  readonly last: {
    readonly state: "Completed" | "Failed" | "Stopped" | "Missed"
    readonly reason: string | null
    readonly atUtc: string
    readonly endedBy: string | null
    readonly url: string | null
  } | null
}

/** This computer, by the id it has in every product. */
export interface ThisComputer {
  readonly id: string
  readonly name: string
}

/** The row of one routine on this computer. */
export function rowOf(source: { readonly id: string, readonly label: string }, routine: ProductRoutine, computer: ThisComputer): RoutineRow {
  const { id, scope, name, schedule, timeZone, nextUtc, canManage, last } = routine
  return {
    id: `${source.id}/${id}`,
    source: source.id,
    label: [source.label, ...scope === null ? [] : [scope], name].join(" · "),
    name, schedule, timeZone, canManage,
    ...(nextUtc !== null && { nextUtc: utc(nextUtc) }),
    isTicked: routine.isOn && runsHere(routine, computer),
    state: stateOf(routine, computer),
    ...(last && { last: {
      outcome: last.state,
      atUtc: utc(last.atUtc),
      ...(last.reason !== null && { reason: last.reason }),
      ...(last.endedBy !== null && { endedBy: last.endedBy }),
      hasReport: last.url !== null,
    } }),
  }
}

/** True when this copy of Workbench is the routine's computer. A plugin on the same computer is another one. */
export function runsHere({ runner }: ProductRoutine, computer: ThisComputer): boolean {
  return runner?.kind === "Workbench" && runner.computerId === computer.id
}

/** What it does now comes first, then why it wouldn't start, then where it runs. */
function stateOf(routine: ProductRoutine, computer: ThisComputer): RoutineState {
  const { isOn, hasNoProjects, runner, current } = routine
  if (current?.state === "Running" || current?.state === "Claimed") {
    const sinceUtc = utc(current.sinceUtc)
    if (current.kind === "Session" || current.computerName === null) return { kind: "inSession", member: current.startedBy }
    return current.computerName === computer.name ? { kind: "running", sinceUtc } : { kind: "runningElsewhere", computer: current.computerName, sinceUtc }
  }
  if (current?.state === "WaitingForYou") return { kind: "question" }
  if (!isOn) return { kind: "off" }
  if (hasNoProjects) return { kind: "noProjects" }
  if (!runner) return { kind: "noComputer" }
  if (runner.pausedSinceUtc !== null) return { kind: "paused", computer: runner.computerName }
  switch (current?.waitsFor?.reason) {
    case "Queue": return { kind: "queued", routine: current.waitsFor.name }
    case "AgentBusy": return { kind: "agentBusy", agent: current.waitsFor.name }
    case "StillRunning": return { kind: "stillRunning" }
    case undefined: return runsHere(routine, computer) ? { kind: "on" } : { kind: "elsewhere", computer: runner.computerName, plugin: runner.kind === "Plugin" }
  }
}

/** The products write the same moment in more than one way. */
function utc(moment: string): string {
  return new Date(moment).toISOString()
}
