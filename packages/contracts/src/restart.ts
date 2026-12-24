import { z } from "zod"

import { agentSchema, setupActionSchema, toolSchema } from "./setup.ts"

/** Something a restart ends or leaves unfinished. The member hears about each before Workbench closes. */
export const restartEffectSchema = z.discriminatedUnion("kind", [
  /** A tab of the console closes. Its agent, if it has one, stops in the middle of whatever it does. */
  z.strictObject({ kind: z.literal("session"), id: z.uuid(), name: z.string().min(1), folder: z.string().min(1), agent: agentSchema.optional() }),
  /** An agent that is still checked before its session opens. Its start is cancelled. */
  z.strictObject({ kind: z.literal("starting"), agent: agentSchema }),
  /** A routine that runs on this computer. Its agent ends in the middle of its work. */
  z.strictObject({ kind: z.literal("routine"), name: z.string().min(1) }),
  /** The lists of what the agents changed. The changes themselves are saved in their products. */
  z.strictObject({ kind: z.literal("changes"), count: z.int().positive() }),
  /** The agent replaces its own program, which goes on without Workbench. Until then the agent can look missing. */
  z.strictObject({ kind: z.literal("agentUpdate"), agent: agentSchema }),
  /** The download of the video tools, which is cancelled. Nothing of it stays. */
  z.strictObject({ kind: z.literal("videoTools") }),
  /** A video that is made or waits for its turn. It is cancelled, and its unfinished file is removed. */
  z.strictObject({ kind: z.literal("export"), name: z.string().min(1) }),
  /** A step of the setup that is cancelled. */
  z.strictObject({ kind: z.literal("step"), tool: toolSchema, action: setupActionSchema }),
])
export type RestartEffect = z.infer<typeof restartEffectSchema>
