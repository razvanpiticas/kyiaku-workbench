import { z } from "zod"

import { agentSchema, setupActionSchema, toolSchema } from "./setup.ts"

/** Something a restart ends or leaves unfinished. The member hears about each before Workbench closes. */
export const restartEffectSchema = z.discriminatedUnion("kind", [
  /** The agent stops in the middle of whatever it does. */
  z.strictObject({ kind: z.literal("session"), id: z.uuid(), agent: agentSchema }),
  /** An agent that is still checked before its session opens. Its start is cancelled. */
  z.strictObject({ kind: z.literal("starting"), agent: agentSchema }),
  /** The list of what the session's agent changed. The changes themselves are saved in their products. */
  z.strictObject({ kind: z.literal("changes"), count: z.int().positive() }),
  /** The agent replaces its own program, which goes on without Workbench. Until then the agent can look missing. */
  z.strictObject({ kind: z.literal("agentUpdate"), agent: agentSchema }),
  /** A step of the setup that is cancelled. */
  z.strictObject({ kind: z.literal("step"), tool: toolSchema, action: setupActionSchema }),
])
export type RestartEffect = z.infer<typeof restartEffectSchema>
