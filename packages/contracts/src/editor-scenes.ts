import { z } from "zod"

import { bytes, fingerprint } from "./editor-values.ts"

/** Project paths are URL names relative to the project's root, never paths on the member's disk. */
const FORBIDDEN = /[\\:?#\p{Cc}]/u
export const scenePathSchema = z.string().min(1).refine(path =>
  !FORBIDDEN.test(path) && path.split("/").every(part => part.trim().length > 0 && part !== "." && part !== ".."),
"Say a file's place from the project's folder on: scenes/loop.html.",
)

/** Benevox's page around the scene. The scene itself comes from its own address. */
const MOST_SCENE_PAGE_LETTERS = 80_000
export const MOST_CODE_BYTES = 16_777_216
const inFolder = z.union([z.strictObject({ code: fingerprint }), z.strictObject({ file: z.uuid() })])
const windowId = z.object({ id: z.uuid() })
const done = z.null()
const ability = "scenes"

export const SCENE_QUESTIONS = {
  "page.knows": { ability, with: z.object({ abilities: z.array(z.string().min(1)) }), value: done },
  "scenes.open": {
    ability,
    with: windowId.extend({
      projectId: z.uuid(),
      document: z.string().min(1).max(MOST_SCENE_PAGE_LETTERS),
      files: z.record(scenePathSchema, inFolder),
    }),
    value: z.object({ missing: z.array(scenePathSchema) }),
  },
  "scenes.where": { ability, with: windowId, value: z.object({ path: z.string().min(1), line: z.int().positive() }).nullable() },
  "scenes.asked": { ability, with: windowId, value: z.array(scenePathSchema) },
  "scenes.seen": { ability, with: windowId.extend({ seen: z.boolean() }), value: done },
  "scenes.close": { ability, with: windowId, value: done },
} as const

export const sceneEndedSchema = z.object({
  kind: z.literal("scenes.ended"), id: z.uuid(), why: z.enum(["Crashed", "TookTooMuch"]), freeBytes: bytes,
  /** The window may have been idle when reclaimed even if the page has asked for it again since. */
  wasSeen: z.boolean().optional(),
})
