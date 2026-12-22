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

/** Why a routine doesn't start or move. The sentence is the product's own and is shown as it is. */
export const refusalSchema = z.object({
  type: z.string().regex(/:problem:routine-refusal$/),
  detail: text,
  reason: z.enum(["Off", "RunsElsewhere", "AlreadyRunning", "AgentBusy", "AgentPaused", "TimeTaken", "NothingDue", "AlreadyBegun"]),
})
