import { z } from "zod"

import { agentSchema, failureSchema } from "./setup.ts"

/** What a routine is doing or waiting for, by the first reason that applies. */
export const routineStateSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("off") }),
  /** This computer runs it at its times. */
  z.strictObject({ kind: z.literal("on") }),
  z.strictObject({ kind: z.literal("elsewhere"), computer: z.string().min(1), plugin: z.boolean() }),
  /** It is on, and nobody chose a computer. */
  z.strictObject({ kind: z.literal("noComputer") }),
  /** It is one for all projects, and none is switched on for it. */
  z.strictObject({ kind: z.literal("noProjects") }),
  z.strictObject({ kind: z.literal("running"), sinceUtc: z.iso.datetime() }),
  z.strictObject({ kind: z.literal("runningElsewhere"), computer: z.string().min(1), sinceUtc: z.iso.datetime() }),
  z.strictObject({ kind: z.literal("inSession"), member: z.string().min(1) }),
  /** Another routine of the same computer goes first. */
  z.strictObject({ kind: z.literal("queued"), routine: z.string().min(1) }),
  z.strictObject({ kind: z.literal("agentBusy"), agent: z.string().min(1) }),
  z.strictObject({ kind: z.literal("stillRunning") }),
  /** Its agent asked something that only a person can decide. */
  z.strictObject({ kind: z.literal("question") }),
  /** Background routines are off on the computer that runs it. */
  z.strictObject({ kind: z.literal("paused"), computer: z.string().min(1) }),
])
export type RoutineState = z.infer<typeof routineStateSchema>

/** A routine of one of the products, as this computer stands to it. */
export const routineRowSchema = z.strictObject({
  /** The source and the product's own id of it, with a slash between. */
  id: z.string().min(1),
  source: z.string().min(1),
  /** The product, what it works on and its name. */
  label: z.string().min(1),
  name: z.string().min(1),
  /** Five cron fields, read in `timeZone`. */
  schedule: z.string().min(1),
  timeZone: z.string().min(1),
  /** When it is due next, as the product says, whether it is on or off. */
  nextUtc: z.iso.datetime().optional(),
  /** It is on, and its computer is this one. */
  isTicked: z.boolean(),
  /** False for a member who may only read the project's routines. */
  canManage: z.boolean(),
  state: routineStateSchema,
  /** What came of it last. */
  last: z.strictObject({
    outcome: z.enum(["Completed", "Failed", "Stopped", "Missed"]),
    atUtc: z.iso.datetime(),
    reason: z.string().min(1).optional(),
    /** The member who stopped it. */
    endedBy: z.string().min(1).optional(),
    hasReport: z.boolean(),
  }).optional(),
})
export type RoutineRow = z.infer<typeof routineRowSchema>

/** What the member reads before a routine runs on this computer. */
export const routinePlanSchema = z.strictObject({
  id: z.string().min(1),
  computer: z.string().min(1),
  agent: agentSchema,
  /** The account that pays for the agent's work. Missing when the agent doesn't say. */
  agentAccount: z.string().min(1).optional(),
  product: z.string().min(1),
  /** The account it works as in the product. */
  account: z.string().min(1),
  /** The services that cost balance and that its instructions name. */
  paidServices: z.array(z.string().min(1)),
  /** Where the report arrives, in words that go on from "Report arrives in". */
  reportsTo: z.string().min(1),
})
export type RoutinePlan = z.infer<typeof routinePlanSchema>

const routineIdSchema = z.string().min(1)
export const routineRequestSchema = z.discriminatedUnion("action", [
  /** Asks every product again. */
  z.strictObject({ action: z.literal("refresh") }),
  /** Collects what the member has to know. Without an agent it takes the one that they used last. */
  z.strictObject({ action: z.literal("plan"), id: routineIdSchema, agent: agentSchema.optional() }),
  z.strictObject({ action: z.literal("turnOn"), id: routineIdSchema, agent: agentSchema }),
  z.strictObject({ action: z.literal("turnOff"), id: routineIdSchema }),
  /** Opens what came of it last on its product's tab. */
  z.strictObject({ action: z.literal("openReport"), id: routineIdSchema }),
])
export type RoutineRequest = z.infer<typeof routineRequestSchema>

/** Where routines come from, and how reading them went. */
export const routineSourceSchema = z.strictObject({
  id: z.string().min(1),
  /** The product's id, for its sign-in. */
  product: z.string().min(1),
  label: z.string().min(1),
  /** It is being asked, and its last answer was none or a problem. A list that is only brought up to date isn't said. */
  reading: z.boolean(),
  /** Why the rows are missing, or older than now. */
  problem: failureSchema.optional(),
})
export type RoutineSource = z.infer<typeof routineSourceSchema>
