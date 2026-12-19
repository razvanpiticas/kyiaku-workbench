import type { AgentUse, Metric, MetricKind, SetupStage } from "@workbench/contracts"

import type { Cohort } from "../../apps/desktop/src/application/measures.ts"
import { pseudonym } from "../../apps/desktop/src/infrastructure/tracking.ts"

/** The week the cohort is measured in. */
export const WEEK = "2026-12-14"
const MONDAY = `${WEEK}T09:00:00.000Z`
const FRIDAY = "2026-12-18T16:00:00.000Z"
const SUNDAY_LATE = "2026-12-20T23:59:00.000Z"
const NEXT_MONDAY = "2026-12-21T00:10:00.000Z"
const WEEK_BEFORE = "2026-12-11T09:00:00.000Z"

interface Details {
  readonly stage?: SetupStage
  readonly memberKey?: string
  readonly runId?: string
}

/** Names an event the way Workbench does: the same names give the same event. */
function event(kind: MetricKind, computer: string, atUtc: string, names: readonly string[] = [], details: Details = {}): Metric {
  const installation = pseudonym(`installation:${computer}`)
  return { kind, eventId: `${kind}.${pseudonym([installation, ...names].join(":"))}`, installation, atUtc, ...details } as Metric
}

const step = (computer: string, stage: SetupStage, atUtc: string) => event("step", computer, atUtc, [stage], { stage })
const member = (account: string) => pseudonym(`mentat:${account}`)
const active = (computer: string, account: string, atUtc: string, week = WEEK) =>
  event("active", computer, atUtc, [member(account), week], { memberKey: member(account) })
const use = (account: string, atUtc: string): AgentUse => ({ memberKey: member(account), atUtc })
const write = (kind: "saved" | "shown", computer: string, run: string, operation: string, atUtc: string) =>
  event(kind, computer, atUtc, [run, operation], { runId: pseudonym(`${computer}:${run}`) })

/**
 * Four new computers and an older one. Ana and Dan reach a session, Mia leaves with an agent that isn't signed in and
 * Ion leaves at once. Three runs save something, and the member sees a change of two of them.
 */
const events: readonly Metric[] = [
  event("installed", "ana", MONDAY),
  step("ana", "opened", MONDAY),
  step("ana", "agentInstalled", FRIDAY),
  step("ana", "agentReady", FRIDAY),
  event("session", "ana", FRIDAY, ["first"]),
  event("session", "ana", SUNDAY_LATE, ["second"]),
  event("installed", "dan", SUNDAY_LATE),
  // Dan's first session falls into the next week and still counts for his installation.
  event("session", "dan", NEXT_MONDAY, ["first"]),
  event("installed", "mia", MONDAY),
  step("mia", "agentInstalled", MONDAY),
  step("mia", "opened", MONDAY),
  event("installed", "ion", FRIDAY),
  step("ion", "opened", FRIDAY),
  // Installed earlier, so not new any more.
  event("installed", "eva", WEEK_BEFORE),
  event("session", "eva", MONDAY, ["first"]),

  active("ana", "ana", FRIDAY),
  // Ana's second computer is still the same member.
  active("ana-laptop", "ana", SUNDAY_LATE),
  active("eva", "eva", MONDAY),
  active("dan", "dan", NEXT_MONDAY, "2026-12-21"),
  // Worked in Workbench without any use of the product's agent server.
  active("ion", "ion", FRIDAY),

  // Only the second of two changes was seen, which is enough for the run.
  write("saved", "ana", "segments", "rename", FRIDAY),
  write("saved", "ana", "segments", "describe", FRIDAY),
  write("shown", "ana", "segments", "describe", FRIDAY),
  write("saved", "eva", "backlog", "move", SUNDAY_LATE),
  write("shown", "eva", "backlog", "move", NEXT_MONDAY),
  // Never seen: what was shown is another change, whose saving nobody reported.
  write("saved", "eva", "labels", "add", FRIDAY),
  write("shown", "eva", "labels", "remove", FRIDAY),
]

export const COHORT: Cohort = {
  week: WEEK,
  events,
  agentUses: [use("ana", MONDAY), use("ana", FRIDAY), use("eva", SUNDAY_LATE), use("dan", MONDAY), use("zoe", WEEK_BEFORE)],
}

/** Every event three times and in the other order, as a destination may have received them. */
export const REPEATED: Cohort = { ...COHORT, events: [...events, ...events, ...events].reverse() }
