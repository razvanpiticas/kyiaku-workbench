import type { RoutineRow, RoutineState } from "@workbench/contracts"

const MOMENT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
const CLOCK = new Intl.DateTimeFormat(undefined, { timeStyle: "short" })

/** A moment on this computer's clock. */
export function moment(utc: string): string {
  return MOMENT.format(new Date(utc))
}

/** What the member reads about a routine beside its dot. */
export function stateWords(state: RoutineState): string {
  switch (state.kind) {
    case "off": return "Off"
    case "on": return "On"
    case "elsewhere": return `Off here · runs on ${state.computer}${state.plugin ? " · plugin" : ""}`
    case "noComputer": return "No computer runs this yet"
    case "noProjects": return "No projects to scan"
    case "running": return `Running since ${CLOCK.format(new Date(state.sinceUtc))}`
    case "runningElsewhere": return `Running on ${state.computer} since ${CLOCK.format(new Date(state.sinceUtc))}`
    case "inSession": return `Running in a session of ${state.member}`
    case "heldElsewhere": return "Already running elsewhere"
    case "queued": return `Waiting for ${state.routine}`
    case "agentBusy": return `Waiting: ${state.agent} is working on another run`
    case "stillRunning": return "Waiting: the run before it is still going"
    case "question": return "Waiting for you"
    case "signedOut": return `Missed: sign in to ${state.product} as ${state.account}`
    case "paused": return `Paused: background routines are off on ${state.computer}`
  }
}

/** What came of it last. */
export function lastWords({ outcome, atUtc, reason, endedBy }: NonNullable<RoutineRow["last"]>): string {
  const at = moment(atUtc)
  if (outcome === "Stopped" && endedBy !== undefined) return `Stopped by ${endedBy} ${at}`
  return `${outcome} ${at}${reason === undefined ? "" : `: ${reason}`}`
}
