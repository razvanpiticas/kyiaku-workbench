import { z } from "zod"

import type { ProductProject } from "../reads.ts"
import { fromEach, listOf, type ProductRoutine } from "../routines.ts"
import type { CallTool } from "../tool-server.ts"

const projectsSchema = listOf(z.object({ key: z.string(), name: z.string(), archivedAtUtc: z.string().nullish() }))
const routinesSchema = listOf(z.object({ routineId: z.uuid(), name: z.string(), schedule: z.string(), timeZone: z.string(), isEnabled: z.boolean() }))

export async function readFusekiProjects(call: CallTool): Promise<ProductProject[]> {
  return projectsSchema.parse(await call("list_projects"))
    .map(({ key, name, archivedAtUtc }) => ({ id: key, name, ...(archivedAtUtc != null && { closed: true }) }))
}

/** Fuseki lists routines one project at a time. Nothing can run in an archived project. */
export async function readFusekiRoutines(call: CallTool): Promise<ProductRoutine[]> {
  const projects = (await readFusekiProjects(call)).filter(({ closed }) => !closed)
  return fromEach(projects, async ({ id, name }) => {
    const routines = routinesSchema.parse(await call("list_routines", { request: { projectKey: id } }))
    return routines.map(({ routineId, ...routine }) => ({ ...routine, id: routineId, project: name }))
  })
}
