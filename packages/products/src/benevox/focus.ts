import { z } from "zod"

import type { RecordFocus } from "../focus.ts"

const ORIGIN = "https://benevox.dev"
const SERVICE = "https://gateway.benevox.dev/studio"
const VIDEO = /^\/dashboard\/studio\/videos\/([0-9a-f-]{36})$/i

const id = z.uuid().transform(value => value.toLowerCase())
const videoSchema = z.object({ displayTitle: z.string().min(1) })

/** The organisation's own videos. Agents change none here, so nothing is ever saved. */
export const benevoxFocus: RecordFocus = {
  recordAt({ pathname }) {
    const entity = id.safeParse(VIDEO.exec(pathname)?.[1])
    if (!entity.success) return undefined
    return { entity: entity.data, webUrl: `${ORIGIN}/dashboard/studio/videos/${entity.data}`, service: `${SERVICE}/videos/${entity.data}` }
  },
  missingStatus: 404,
  titleOf: answer => videoSchema.safeParse(answer).data?.displayTitle,
  missing: "This draft is missing.",
}
