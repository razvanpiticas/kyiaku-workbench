import { z } from "zod"

import { listOf } from "../lists.ts"
import type { ProductProject } from "../reads.ts"
import type { CallTool } from "../tool-server.ts"

const projectsSchema = listOf(z.object({ key: z.string(), name: z.string(), archivedAtUtc: z.string().nullish() }))

export async function readFusekiProjects(call: CallTool): Promise<ProductProject[]> {
  return projectsSchema.parse(await call("list_projects"))
    .map(({ key, name, archivedAtUtc }) => ({ id: key, name, ...(archivedAtUtc != null && { closed: true }) }))
}
