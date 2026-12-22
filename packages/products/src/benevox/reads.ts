import { z } from "zod"

import { listOf } from "../lists.ts"
import type { ProductReads } from "../reads.ts"

const channelsSchema = listOf(z.object({ id: z.uuid(), title: z.string() }))

/** Everything in Benevox belongs to a channel. */
export const benevoxReads: ProductReads = {
  projects: async call => channelsSchema.parse(await call("list_channels")).map(({ id, title }) => ({ id, name: title })),
  projectField: "channelId",
}
