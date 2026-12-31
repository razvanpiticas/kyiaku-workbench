import { z } from "zod"

import { agentSchema, failureSchema, TOOL_LABEL } from "./setup.ts"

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
  /** It runs, and not on a computer that Workbench knows. */
  z.strictObject({ kind: z.literal("heldElsewhere") }),
  /** Another routine of the same computer goes first. */
  z.strictObject({ kind: z.literal("queued"), routine: z.string().min(1) }),
  z.strictObject({ kind: z.literal("agentBusy"), agent: z.string().min(1) }),
  z.strictObject({ kind: z.literal("stillRunning") }),
  /** Its agent asked something that only a person can decide. */
  z.strictObject({ kind: z.literal("question") }),
  /** Background routines are off on the computer that runs it. */
  z.strictObject({ kind: z.literal("paused"), computer: z.string().min(1) }),
  /** It was due here while the account it works as wasn't signed in to its product. */
  z.strictObject({ kind: z.literal("signedOut"), product: z.string().min(1), account: z.string().min(1) }),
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
  /** The project or channel that it belongs to. Missing for one that works on all of them, or on none. */
  project: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }).optional(),
  /** Only the product's administrators see it. */
  adminOnly: z.boolean(),
  /** Five cron fields, read in `timeZone`. */
  schedule: z.string().min(1),
  timeZone: z.string().min(1),
  /** What one for all projects works on, by name and in that order. Empty while it covers none, missing for every other. */
  projects: z.array(z.string().min(1)).optional(),
  /** When it is due next, as the product says, whether it is on or off. */
  nextUtc: z.iso.datetime().optional(),
  /** It is on in its product, whichever computer runs it. */
  isOn: z.boolean(),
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
  /** It runs here now, and this kept the plugin's old entry from being removed. The entry starts nothing any more. */
  leftEntry: z.string().min(1).optional(),
})
export type RoutineRow = z.infer<typeof routineRowSchema>

/** What has to be ready before a routine can run on this computer. Each has a row in Settings. */
export const routineNeedSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("background") }),
  z.strictObject({ kind: z.literal("missing"), agent: agentSchema }),
  z.strictObject({ kind: z.literal("signedOut"), agent: agentSchema }),
  z.strictObject({ kind: z.literal("tooOld"), agent: agentSchema, version: z.string().min(1), least: z.string().min(1) }),
  /** The agent is there and couldn't be checked. */
  z.strictObject({ kind: z.literal("unread"), agent: agentSchema, reason: z.string().min(1) }),
  z.strictObject({ kind: z.literal("signIn"), product: z.string().min(1), label: z.string().min(1) }),
])
export type RoutineNeed = z.infer<typeof routineNeedSchema>

/** The member reads it before the routine runs here, and its product hears it when an agent can't start. */
export function needWords(need: RoutineNeed): string {
  switch (need.kind) {
    case "background": return "Background routines are off."
    case "missing": return `${TOOL_LABEL[need.agent]} isn't installed.`
    case "signedOut": return `${TOOL_LABEL[need.agent]} is signed out.`
    case "tooOld": return `${TOOL_LABEL[need.agent]} ${need.version} is too old. It needs ${need.least} or later.`
    case "unread": return need.reason
    case "signIn": return `Nobody is signed in to ${need.label}.`
  }
}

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
  /** The computer that runs it now, and stops when the member moves it here. */
  runsOn: z.strictObject({
    id: z.uuid(),
    name: z.string().min(1),
    /** The product's plugin starts it on this very computer, which goes on running it. */
    isPluginHere: z.boolean(),
  }).optional(),
  /** The product's plugin has an entry for it in this computer's own scheduler, which goes when Workbench runs it. */
  pluginEntry: z.boolean(),
  /** It can't be turned on here before each of them is ready. */
  needs: z.array(routineNeedSchema),
})
export type RoutinePlan = z.infer<typeof routinePlanSchema>

const routineIdSchema = z.string().min(1)
export const routineRequestSchema = z.discriminatedUnion("action", [
  /** Asks every product again. */
  z.strictObject({ action: z.literal("refresh") }),
  /** Collects what the member has to know. Without an agent it takes the one that they used last. */
  z.strictObject({ action: z.literal("plan"), id: routineIdSchema, agent: agentSchema.optional() }),
  /** The answer holds a new plan when another computer took the routine meanwhile, and nothing changed. */
  z.strictObject({ action: z.literal("turnOn"), id: routineIdSchema, agent: agentSchema }),
  /** Takes it from the computer that the member read about. Answers like `turnOn`. */
  z.strictObject({ action: z.literal("move"), id: routineIdSchema, agent: agentSchema, from: z.uuid() }),
  z.strictObject({ action: z.literal("turnOff"), id: routineIdSchema }),
  /**
   * Runs it once here, on or off, and leaves its times alone. The answer holds a plan when something that it needs is
   * missing, and nothing started.
   */
  z.strictObject({ action: z.literal("runNow"), id: routineIdSchema }),
  /** Ends the agent that works on it here. */
  z.strictObject({ action: z.literal("stop"), id: routineIdSchema }),
  /** Opens what came of it last on its product's tab. */
  z.strictObject({ action: z.literal("openReport"), id: routineIdSchema }),
  /** Opens what its agent asked on its product's tab. */
  z.strictObject({ action: z.literal("openQuestion"), id: routineIdSchema }),
  /** Tries again to remove the plugin's old entry. */
  z.strictObject({ action: z.literal("removeEntry"), id: routineIdSchema }),
])
export type RoutineRequest = z.infer<typeof routineRequestSchema>

/** Where routines come from, and how reading them went. */
export const routineSourceSchema = z.strictObject({
  id: z.string().min(1),
  /** The product's id, for its sign-in. */
  product: z.string().min(1),
  label: z.string().min(1),
  /** What the product calls the thing that a routine belongs to, such as a project. */
  routinesPer: z.string().min(1),
  /** It is being asked, and its last answer was none or a problem. A list that is only brought up to date isn't said. */
  reading: z.boolean(),
  /** Why the rows are missing, or older than now. */
  problem: failureSchema.optional(),
})
export type RoutineSource = z.infer<typeof routineSourceSchema>
