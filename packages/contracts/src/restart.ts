import { z } from "zod"

import { agentSchema, setupActionSchema, toolSchema } from "./setup.ts"

/** Something a restart ends or leaves unfinished. The member hears about each before Workbench closes. */
export const restartEffectSchema = z.discriminatedUnion("kind", [
  /** The agent stops in the middle of whatever it does. */
  z.strictObject({ kind: z.literal("session"), id: z.uuid(), agent: agentSchema }),
  /** A delete that waits for the member's answer. The question goes, and the record stays. */
  z.strictObject({ kind: z.literal("question"), id: z.uuid(), code: z.string().min(1) }),
  /** An approved delete that the product didn't confirm yet. Nothing restarts before its outcome was shown. */
  z.strictObject({ kind: z.literal("deleting"), id: z.uuid(), code: z.string().min(1) }),
  /** The agent replaces its own program, which goes on without Workbench. Until then the agent can look missing. */
  z.strictObject({ kind: z.literal("agentUpdate"), agent: agentSchema }),
  /** A step of the setup that is cancelled. */
  z.strictObject({ kind: z.literal("step"), tool: toolSchema, action: setupActionSchema }),
])
export type RestartEffect = z.infer<typeof restartEffectSchema>
