import { METRIC_KIND, SETUP_STAGES, type AgentUse, type Metric, type MetricKind, type SetupStage } from "@workbench/contracts"

import { weekOf } from "../domain/week.ts"

/** What an analyst measures one UTC week with. */
export interface Cohort {
  /** The Monday the week starts with, as `weekOf` names it. */
  readonly week: string
  /** Every event up to now, also from other weeks and with repeats. */
  readonly events: readonly Metric[]
  /** Accounts that used a product's agent server. */
  readonly agentUses: readonly AgentUse[]
}

/** How many of a group that has at least one member. */
export interface Share {
  readonly count: number
  readonly of: number
}

/** Undefined means that there was nobody to measure. Zero would be an answer. */
export interface Measures {
  /** Agent users who worked with an agent in Workbench that week. */
  readonly weeklyUse: Share | undefined
  /** New installations of that week that ever opened a checked agent. */
  readonly firstSession: Share | undefined
  /** Where the other new installations stopped, as far as it is known. */
  readonly lastStep: LastSteps | undefined
  /** Runs that saved something that week, with at least one of those changes shown in place. */
  readonly shownInPlace: Share | undefined
}

/** Installations by the last stage they reached. */
export type LastSteps = Readonly<Partial<Record<SetupStage | "unknown", number>>>

type Event<Kind extends MetricKind> = Extract<Metric, { kind: Kind }>

export function aggregate({ week, events, agentUses }: Cohort): Measures {
  const all = onceEach(events)
  const of = <Kind extends MetricKind>(kind: Kind) => all.filter((event): event is Event<Kind> => event.kind === kind)
  const inWeek = ({ atUtc }: { readonly atUtc: string }) => weekOf(new Date(atUtc)) === week

  const agentUsers = new Set(agentUses.filter(inWeek).map(({ memberKey }) => memberKey))
  const active = new Set(of(METRIC_KIND.active).filter(inWeek).map(({ memberKey }) => memberKey))

  const installed = new Set(of(METRIC_KIND.installed).filter(inWeek).map(({ installation }) => installation))
  const started = new Set(of(METRIC_KIND.session).map(({ installation }) => installation))
  const stopped = new Set([...installed].filter(installation => !started.has(installation)))

  const shown = new Set(of(METRIC_KIND.shown).map(writeOf))
  const saved = of(METRIC_KIND.saved).filter(inWeek)
  const writing = new Set(saved.map(runOf))
  const seen = new Set(saved.filter(event => shown.has(writeOf(event))).map(runOf))

  return {
    weeklyUse: shareOf(agentUsers, active),
    firstSession: shareOf(installed, started),
    lastStep: stopped.size > 0 ? lastSteps(stopped, of(METRIC_KIND.step)) : undefined,
    shownInPlace: shareOf(writing, seen),
  }
}

/** The share in percent, with one decimal. */
export function percentOf({ count, of }: Share): number {
  return Math.round(count / of * 1000) / 10
}

/** The first report of each event. A destination may receive the same one several times. */
function onceEach(events: readonly Metric[]): Metric[] {
  const first = new Map<string, Metric>()
  for (const event of events) {
    const known = first.get(event.eventId)
    if (!known || timeOf(event) < timeOf(known)) first.set(event.eventId, event)
  }
  return [...first.values()]
}

/** How many of the group are also among the others. */
function shareOf(group: ReadonlySet<string>, others: ReadonlySet<string>): Share | undefined {
  return group.size > 0 ? { count: [...group].filter(key => others.has(key)).length, of: group.size } : undefined
}

/** `saved` and `shown` events of one write differ only in the kind at the start of their id. */
function writeOf({ kind, eventId, installation, runId }: Event<"saved" | "shown">): string {
  return `${installation}:${runId}:${eventId.slice(kind.length)}`
}

/** Runs of two computers never count as one. */
function runOf({ installation, runId }: Event<"saved">): string {
  return `${installation}:${runId}`
}

function lastSteps(installations: ReadonlySet<string>, steps: readonly Event<"step">[]): LastSteps {
  const latest = new Map<string, Event<"step">>()
  for (const step of steps) {
    const known = latest.get(step.installation)
    if (!known || isLater(step, known)) latest.set(step.installation, step)
  }
  const counts: Partial<Record<SetupStage | "unknown", number>> = {}
  for (const installation of installations) {
    const stage = latest.get(installation)?.stage ?? "unknown"
    counts[stage] = (counts[stage] ?? 0) + 1
  }
  return counts
}

/** Stages reached in the same moment keep the order setup has. */
function isLater(step: Event<"step">, known: Event<"step">): boolean {
  if (timeOf(step) !== timeOf(known)) return timeOf(step) > timeOf(known)
  return SETUP_STAGES.indexOf(step.stage) > SETUP_STAGES.indexOf(known.stage)
}

function timeOf({ atUtc }: { readonly atUtc: string }): number {
  return Date.parse(atUtc)
}
