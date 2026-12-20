import { z } from "zod"

import { agentSchema, setupActionSchema, toolSchema } from "./setup.ts"

/** A delete that waits for the member's answer. When Workbench ends, the question goes and the record stays. */
const questionSchema = z.strictObject({ kind: z.literal("question"), id: z.uuid(), code: z.string().min(1) })
/** An approved delete that the product didn't confirm yet. */
const deletingSchema = z.strictObject({ kind: z.literal("deleting"), id: z.uuid(), code: z.string().min(1) })

/** A decision about a delete that is still open. The member hears about it before the window closes. */
export const openDecisionSchema = z.discriminatedUnion("kind", [questionSchema, deletingSchema])
export type OpenDecision = z.infer<typeof openDecisionSchema>

/** Something a restart ends or leaves unfinished. The member hears about each before Workbench closes. */
export const restartEffectSchema = z.discriminatedUnion("kind", [
  /** The agent stops in the middle of whatever it does. */
  z.strictObject({ kind: z.literal("session"), id: z.uuid(), agent: agentSchema }),
  /** An agent that is still checked before its session opens. Its start is cancelled. */
  z.strictObject({ kind: z.literal("starting"), agent: agentSchema }),
  /** The list of what the session's agent changed. The changes themselves are saved in their products. */
  z.strictObject({ kind: z.literal("changes"), count: z.int().positive() }),
  questionSchema,
  /** Nothing restarts before its outcome was shown. */
  deletingSchema,
  /** The agent replaces its own program, which goes on without Workbench. Until then the agent can look missing. */
  z.strictObject({ kind: z.literal("agentUpdate"), agent: agentSchema }),
  /** A step of the setup that is cancelled. */
  z.strictObject({ kind: z.literal("step"), tool: toolSchema, action: setupActionSchema }),
])
export type RestartEffect = z.infer<typeof restartEffectSchema>
