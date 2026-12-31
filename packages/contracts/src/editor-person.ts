import { z } from "zod"

import { localFileSchema } from "./editor-files.ts"
import { scenePathSchema } from "./editor-scenes.ts"
import { bytes } from "./editor-values.ts"

const installed = z.enum(["Missing", "Installing", "Ready", "Failed"])
const share = z.number().min(0).max(1)
export const personToolsSchema = z.object({
  clips: installed,
  photographs: installed,
  share,
  neededBytes: bytes.nullable(),
  clipBytes: bytes,
  photographBytes: bytes,
})
export type PersonToolsState = z.infer<typeof personToolsSchema>

const job = z.object({ id: z.uuid() })
export const personProgressSchema = job.extend({
  projectId: z.uuid(),
  fileName: z.string().min(1),
  share,
  secondsLeft: z.int().nonnegative().nullable(),
  status: z.enum(["Waiting", "Running", "Completed", "NeedsDownload", "Stopped", "Failed"]),
  photograph: z.boolean(),
  /** Only the agent's run adds it to Studio itself. The page can add its own by the local file below. */
  fileId: z.uuid().optional(),
  file: localFileSchema.optional(),
  path: scenePathSchema.optional(),
  why: z.string().min(1).optional(),
})
export type PersonProgress = z.infer<typeof personProgressSchema>

const ability = "scenes"
export const PERSON_QUESTIONS = {
  "person.standing": { ability, with: z.object({}), value: personToolsSchema },
  "person.install": { ability, byPress: true, with: z.object({ photographs: z.boolean() }), value: personToolsSchema },
  "person.cutOut": {
    ability, byPress: true,
    /** Here fileId means a local file, as on files.pick. */
    with: job.extend({ projectId: z.uuid(), fileId: z.uuid(), to: scenePathSchema.optional() }),
    value: personProgressSchema,
  },
  "person.stop": { ability, with: job, value: personProgressSchema },
} as const

export const PERSON_EVENTS = [
  personProgressSchema.extend({ kind: z.literal("person") }),
  personToolsSchema.extend({ kind: z.literal("personTools") }),
] as const
