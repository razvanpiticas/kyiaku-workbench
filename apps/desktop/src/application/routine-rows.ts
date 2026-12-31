import type { Agent, RoutineRow, RoutineState } from "@workbench/contracts"

/** A routine as its product tells it. */
export interface ProductRoutine {
  readonly id: string
  readonly projectId: string | null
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
  /** The projects that one for all projects works on, in that order. Missing for every other, and while it covers none. */
  readonly projects?: readonly { readonly id: string, readonly name: string }[] | undefined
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
    /** Where a person goes on from there: the question that is open, else the run. */
    readonly url: string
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

/** What this computer knows about itself and a routine, and the product may not. */
export interface OwnStanding {
  readonly computer: ThisComputer
  /** Background routines are off here. */
  readonly isPaused: boolean
  /** An agent of this Workbench works on it. */
  readonly isAtWork: boolean
  /** It was due while its account wasn't signed in, and still isn't. */
  readonly missedSignIn: boolean
  /** Why the plugin's old entry for it is still on this computer. */
  readonly leftEntry: string | undefined
  /** The routine that runs here while this one waits for its turn. */
  readonly waitsFor: string | undefined
}

/** The row of one routine on this computer. */
export function rowOf(source: { readonly id: string, readonly label: string, readonly adminOnly: boolean }, routine: ProductRoutine, own: OwnStanding): RoutineRow {
  const { id, projectId, scope, name, schedule, timeZone, nextUtc, isOn, canManage, last } = routine
  const state = stateOf(source.label, routine, own)
  const isTicked = isOn && runsHere(routine, own.computer)
  const projects = routine.hasNoProjects ? [] : routine.projects?.map(project => project.name)
  return {
    id: `${source.id}/${id}`,
    source: source.id,
    adminOnly: source.adminOnly,
    label: [source.label, ...scope === null ? [] : [scope], name].join(" · "),
    name, schedule, timeZone, isOn, canManage,
    ...(projectId !== null && scope !== null && { project: { id: projectId, name: scope } }),
    ...(projects && { projects }),
    // What was next came while nobody could ask for the time after it.
    ...(nextUtc !== null && state.kind !== "signedOut" && { nextUtc: utc(nextUtc) }),
    isTicked,
    state,
    ...(last && { last: {
      outcome: last.state,
      atUtc: utc(last.atUtc),
      ...(last.reason !== null && { reason: last.reason }),
      ...(last.endedBy !== null && { endedBy: last.endedBy }),
      hasReport: last.url !== null,
    } }),
    ...(isTicked && own.leftEntry !== undefined && { leftEntry: own.leftEntry }),
  }
}

/** True when this copy of Workbench is the routine's computer. A plugin on the same computer is another one. */
export function runsHere({ runner }: ProductRoutine, computer: ThisComputer): boolean {
  return runner?.kind === "Workbench" && runner.computerId === computer.id
}

/** What it does now comes first, then why it wouldn't start, then where it runs. */
function stateOf(product: string, routine: ProductRoutine, { computer, isPaused, isAtWork, missedSignIn, waitsFor }: OwnStanding): RoutineState {
  const { isOn, hasNoProjects, runner, current } = routine
  // What the product said before the account left may be long over.
  if (isOn && runner && missedSignIn && !isPaused) return { kind: "signedOut", product, account: runner.account.name }
  if (current?.state === "Running" || current?.state === "Claimed") {
    const sinceUtc = utc(current.sinceUtc)
    // The one routine without a scope has a machine of its own beside the computers, and says no more than that it runs.
    if (routine.scope === null && current.computerName === null) return { kind: "heldElsewhere" }
    if (current.kind === "Session" || current.computerName === null) return { kind: "inSession", member: current.startedBy }
    // The plugin on this computer has its name too, and so may another computer. Neither is this Workbench's to stop.
    const isOwn = isAtWork || runsHere(routine, computer) && current.computerName === computer.name
    return isOwn ? { kind: "running", sinceUtc } : { kind: "runningElsewhere", computer: current.computerName, sinceUtc }
  }
  if (current?.state === "WaitingForYou") return { kind: "question" }
  if (!isOn) return { kind: "off" }
  if (hasNoProjects) return { kind: "noProjects" }
  if (!runner) return { kind: "noComputer" }
  if (runner.pausedSinceUtc !== null || isPaused && runsHere(routine, computer)) return { kind: "paused", computer: runner.computerName }
  switch (current?.waitsFor?.reason) {
    case "Queue": return { kind: "queued", routine: current.waitsFor.name }
    case "AgentBusy": return { kind: "agentBusy", agent: current.waitsFor.name }
    case "StillRunning": return { kind: "stillRunning" }
    case undefined:
      if (waitsFor !== undefined) return { kind: "queued", routine: waitsFor }
      return runsHere(routine, computer) ? { kind: "on" } : { kind: "elsewhere", computer: runner.computerName, plugin: runner.kind === "Plugin" }
  }
}

/** The products write the same moment in more than one way. */
function utc(moment: string): string {
  return new Date(moment).toISOString()
}
