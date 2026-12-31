import { z } from "zod"

import { scenePathSchema } from "./editor-scenes.ts"
import { effectsSchema, groupsSchema, orderedSoundSchema } from "./editor-sound.ts"
import { milliseconds } from "./editor-values.ts"

/** Requests for a page contain project ids and times only. The agent's disk paths stay in Workbench. */
const projectId = z.uuid()
const request = z.uuid()
const fromTo = { fromMs: milliseconds.optional(), toMs: milliseconds.optional() }
const momentsMs = z.array(milliseconds).min(1)
const share = z.number().min(0).max(1)
const box = z.object({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() })
const corner = z.object({ x: share, y: share, width: share.positive(), height: share.positive() })
  .refine(({ x, y, width, height }) => x + width <= 1 && y + height <= 1, "The corner must fit inside the picture.")
const dimensions = z.object({ width: z.int().positive(), height: z.int().positive() })
const stretch = z.object({ fromMs: milliseconds, toMs: milliseconds, count: z.int().positive() })
  .refine(({ fromMs, toMs }) => fromMs <= toMs, "The first moment must be before the last.")
const sight = {
  projectId, momentsMs: momentsMs.optional(), stretch: stretch.optional(), stills: z.literal(true).optional(),
  elementId: z.uuid().optional(), page: scenePathSchema.optional(), values: z.record(z.string(), z.json()).optional(), lengthMs: z.int().positive().optional(),
  size: z.union([z.enum(["Full", "Small"]), dimensions]).optional(), corner: corner.optional(), asSheet: z.boolean().optional(), isQuick: z.boolean().optional(),
}
const check = { projectId, elementIds: z.array(z.uuid()).min(1).optional(), ...fromTo }
const hear = { elementId: z.uuid().optional(), ...fromTo }

export const SIGHT_EVENTS = [
  z.object({ kind: z.literal("agentSight"), request, ...sight }),
  z.object({ kind: z.literal("agentCompare"), request, projectId, momentsMs }),
  z.object({ kind: z.literal("agentCheck"), request, ...check }),
  z.object({ kind: z.literal("agentHear"), request, projectId, ...hear }),
] as const

const picture = z.int().nonnegative()
const moments = z.array(z.object({ atMs: milliseconds, scene: z.string().nullable(), words: z.string(), missing: z.array(z.string()), picture }))
const findings = z.array(z.object({
  kind: z.string().min(1), scene: z.string().nullable(), elementId: z.uuid().nullable(), fromMs: milliseconds, toMs: milliseconds,
  place: box.nullable(), words: z.string(), what: z.string().optional(), isMeant: z.boolean(), picture: picture.optional(),
}))
const heard = z.object({
  sound: z.array(orderedSoundSchema), groups: groupsSchema.optional(), effects: effectsSchema.optional(), lengthMs: milliseconds,
  loudness: z.object({ liftDb: z.number(), lufs: z.number(), peakDb: z.number() }).optional(),
  words: z.array(z.object({ text: z.string(), fromMs: milliseconds, toMs: milliseconds })),
})

export const SIGHT_QUESTIONS = {
  "sight.done": {
    ability: "scenes", with: z.object({ request, moments: moments.optional(), findings: findings.optional(), hear: heard.optional() }), value: z.null(),
  },
  "sight.failed": { ability: "scenes", with: z.object({ request, why: z.string().min(1) }), value: z.null() },
} as const

const path = z.string().min(1).refine(name => !name.includes("\0"))
const side = z.union([
  z.strictObject({ projectId, momentsMs }), z.strictObject({ picture: path }), z.strictObject({ video: path, momentsMs }),
])

export const seeInputSchema = z.strictObject({ ...sight, into: path.optional() })
  .refine(({ momentsMs, stretch, stills }) => [momentsMs, stretch, stills].filter(Boolean).length === 1, "Choose momentsMs, a stretch, or stills.")
  .refine(({ page, elementId }) => !page || !elementId, "Name an element or a page to see alone.")
export const hearInputSchema = z.strictObject({ ...hear, projectId: projectId.optional(), file: path.optional() })
  .refine(({ file, projectId, elementId }) => file ? !projectId && !elementId : !!projectId, "Name a project or a file.")
  .refine(({ fromMs, toMs }) => toMs === undefined || toMs > (fromMs ?? 0), "Listen until after the first moment.")
export const checkInputSchema = z.strictObject(check)
  .refine(({ fromMs, toMs }) => toMs === undefined || toMs > (fromMs ?? 0), "Check until after the first moment.")
export const compareInputSchema = z.strictObject({ one: side, other: side, into: path.optional() })

export type SightInput =
  | { action: "see_video", input: z.infer<typeof seeInputSchema> }
  | { action: "compare_pictures", input: z.infer<typeof compareInputSchema> }
  | { action: "hear_video", input: z.infer<typeof hearInputSchema> }
  | { action: "check_video", input: z.infer<typeof checkInputSchema> }
