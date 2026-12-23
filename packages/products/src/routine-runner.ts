import { z } from "zod"

/**
 * Version 1 of the contract by which a computer asks a product about its routines. The three products answer the same
 * paths with the same JSON, which `tests/fixtures/routine-runner-v1.json` holds. Members that this version doesn't know
 * are left out, because later ones only add some.
 */
export const RUNNER_CONTRACT = 1

const time = z.iso.datetime({ offset: true })
const text = z.string().min(1)
const startKindSchema = z.enum(["Scheduled", "CatchUp", "RunNow", "Session"])
const agentSchema = z.enum(["claude-code", "codex"])

export const runnerRoutineSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid().nullable(),
  /** What it works on by name, or null for one that belongs to no project. */
  scope: text.nullable(),
  name: text,
  schedule: text,
  timeZone: text,
  isOn: z.boolean(),
  canManage: z.boolean(),
  agentName: text.nullable(),
  paidServices: z.array(text),
  reportsTo: text,
  nextUtc: time.nullable(),
  hasNoProjects: z.boolean(),
  /** What a routine for all projects works on, in that order. Every other one leaves it out, and so does one that covers none. */
  projects: z.array(z.object({ id: z.uuid(), name: text })).min(1).optional(),
  runner: z.object({
    computerId: z.uuid(),
    computerName: text,
    kind: z.enum(["Workbench", "Plugin"]),
    agent: agentSchema.nullable(),
    account: z.object({ id: text, name: text }),
    lastContactUtc: time.nullable(),
    pausedSinceUtc: time.nullable(),
  }).nullable(),
  current: z.object({
    startId: z.uuid(),
    kind: startKindSchema,
    state: z.enum(["Waiting", "Claimed", "Running", "WaitingForYou"]),
    sinceUtc: time,
    waitsFor: z.object({ reason: z.enum(["Queue", "AgentBusy", "StillRunning"]), name: text }).nullable(),
    computerName: text.nullable(),
    startedBy: text,
    url: z.url(),
  }).nullable(),
  last: z.object({
    startId: z.uuid(),
    kind: startKindSchema,
    state: z.enum(["Completed", "Failed", "Stopped", "Missed"]),
    reason: text.nullable(),
    atUtc: time,
    endedBy: text.nullable(),
    url: z.url().nullable(),
  }).nullable(),
})
export type RunnerRoutine = z.infer<typeof runnerRoutineSchema>

/** Read before the rest, so that another version is told apart from a broken answer. */
export const runnerContractSchema = z.object({ contract: z.int() })
export const runnerListSchema = z.object({ contract: z.literal(RUNNER_CONTRACT), nowUtc: time, routines: z.array(runnerRoutineSchema) })
export type RunnerList = z.infer<typeof runnerListSchema>

/** The computer that asks to run a routine. */
export interface SetRunner {
  readonly computerId: string
  readonly computerName: string
  readonly agent: z.infer<typeof agentSchema>
  /** The computer the member agreed to take it from, or null when nobody was asked. */
  readonly replaces: string | null
}

/** What a computer says when it asks what is due on it. */
export interface Contact {
  readonly computerId: string
  readonly computerName: string
  readonly workbenchVersion: string
  /** Background routines are off on it. */
  readonly isPaused: boolean
  /** The starts it still works on. Naming one renews it. */
  readonly running: readonly string[]
  /** What waits there until the routine `forRoutine` ended. */
  readonly waiting: readonly { readonly routineId: string, readonly projectId: string | null, readonly scheduledForUtc: string | null, readonly forRoutine: string }[]
  /** Scheduled times it couldn't even ask for. */
  readonly notStarted: readonly { readonly routineId: string, readonly projectId: string | null, readonly scheduledForUtc: string, readonly reason: "SignedOut" }[]
}

export const contactAnswerSchema = z.object({
  contract: z.literal(RUNNER_CONTRACT),
  nowUtc: time,
  /** What the computer may start now, the earliest first. */
  due: z.array(z.object({ routineId: z.uuid(), projectId: z.uuid().nullable(), kind: z.enum(["Scheduled", "CatchUp"]), scheduledForUtc: time.nullable(), name: text })),
  /** The next time of every routine that is on and runs there. */
  next: z.array(z.object({ routineId: z.uuid(), nextUtc: time })),
  /** The starts it holds, whether or not it still knows of them. */
  open: z.array(z.object({ startId: z.uuid(), routineId: z.uuid(), projectId: z.uuid().nullable(), state: z.enum(["Claimed", "Running"]) })),
  /** The starts whose agent has to end. */
  stop: z.array(z.uuid()),
})
export type ContactAnswer = z.infer<typeof contactAnswerSchema>

/** A computer asks for one start. The same key again is the same claim. */
export interface Claim {
  readonly key: string
  readonly kind: "Scheduled" | "CatchUp" | "RunNow"
  readonly projectId: string | null
  readonly scheduledForUtc: string | null
  readonly computerId: string
  readonly computerName: string
  readonly agent: z.infer<typeof agentSchema>
}

export const startedSchema = z.object({
  startId: z.uuid(),
  state: z.literal("Claimed"),
  runId: z.uuid().nullable(),
  runUrl: z.url(),
  /** What the agent begins with, whole. */
  instructions: text,
  /** The services that cost balance and that the instructions name. */
  paidServices: z.array(text),
})
export type Started = z.infer<typeof startedSchema>

export interface EndStart {
  /** "Ended" is an agent that ended by itself, however its work went. */
  readonly outcome: "Ended" | "Failed" | "Stopped"
  readonly reason: string | null
}

export const endedStartSchema = z.object({
  state: z.enum(["Claimed", "Running", "WaitingForYou", "Completed", "Failed", "Stopped", "Missed"]),
  reportUrl: z.url().nullable(),
})
export type EndedStart = z.infer<typeof endedStartSchema>

/** Why a routine doesn't start or move. The sentence is the product's own and is shown as it is. */
export const refusalSchema = z.object({
  type: z.string().regex(/:problem:routine-refusal$/),
  detail: text,
  reason: z.enum(["Off", "RunsElsewhere", "AlreadyRunning", "AgentBusy", "AgentPaused", "TimeTaken", "NothingDue", "AlreadyBegun"]),
})
export type RefusalReason = z.infer<typeof refusalSchema>["reason"]

/** Why an organisation may read and change nothing: its plan ended. The sentence is the product's own and is shown as it is. */
export const readOnlySchema = z.object({ detail: text })
