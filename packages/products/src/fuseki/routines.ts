import { z } from "zod"

import type { ProductProject } from "../access.ts"
import { fromEach, listOf, type ProductRoutine } from "../routines.ts"
import type { CallTool } from "../tools.ts"

const projectsSchema = listOf(z.object({ key: z.string(), name: z.string(), archivedAtUtc: z.string().nullish() }))
const routinesSchema = listOf(z.object({ routineId: z.uuid(), name: z.string(), schedule: z.string(), timeZone: z.string(), isEnabled: z.boolean() }))

export async function readFusekiProjects(call: CallTool): Promise<ProductProject[]> {
  return projectsSchema.parse(await call("list_projects")).map(({ key, name }) => ({ id: key, name }))
}

/** Fuseki lists routines one project at a time. Nothing can run in an archived project. */
export async function readFusekiRoutines(call: CallTool): Promise<ProductRoutine[]> {
  const projects = projectsSchema.parse(await call("list_projects")).filter(({ archivedAtUtc }) => archivedAtUtc == null)
  return fromEach(projects, async ({ key, name }) => {
    const routines = routinesSchema.parse(await call("list_routines", { request: { projectKey: key } }))
    return routines.map(({ routineId, ...routine }) => ({ ...routine, id: routineId, project: name }))
  })
}
