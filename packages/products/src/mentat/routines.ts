import { z } from "zod"

import type { ProductProject } from "../reads.ts"
import { fromEach, listOf, type ProductRoutine } from "../routines.ts"
import type { CallTool } from "../tool-server.ts"

/** The most rows Mentat puts on one page. */
const PAGE_SIZE = 200

/** Mentat stops all work in a project with one of these. It calls the others Active or AwaitingUnlock. */
const CLOSED: readonly (string | undefined)[] = ["Killed", "Archived"]

/** Portfolios come in the same pages, without a status. */
const pageSchema = z.object({ items: z.array(z.object({ id: z.uuid(), name: z.string(), status: z.string().optional() })), totalCount: z.int() })
const routinesSchema = listOf(z.object({ id: z.uuid(), name: z.string(), schedule: z.string(), timeZone: z.string(), isEnabled: z.boolean() }))

/** Mentat lists projects one portfolio at a time. */
export async function readMentatProjects(call: CallTool): Promise<ProductProject[]> {
  const portfolios = await allPages(call, "list_portfolios", {})
  const projects = await fromEach(portfolios, ({ id }) => allPages(call, "list_projects", { portfolioId: id }))
  return projects.map(({ id, name, status }) => ({ id, name, ...(CLOSED.includes(status) && { closed: true }) }))
}

/** Mentat lists routines one project at a time. */
export async function readMentatRoutines(call: CallTool): Promise<ProductRoutine[]> {
  return fromEach(await readMentatProjects(call), async ({ id, name }) => {
    const routines = routinesSchema.parse(await call("list_routines", { request: { projectId: id } }))
    return routines.map(routine => ({ ...routine, project: name }))
  })
}

async function allPages(call: CallTool, tool: string, request: Readonly<Record<string, string>>) {
  const rows: z.infer<typeof pageSchema>["items"] = []
  for (let pageNumber = 1; ; pageNumber += 1) {
    const { items, totalCount } = pageSchema.parse(await call(tool, { request: { ...request, pageNumber, pageSize: PAGE_SIZE } }))
    rows.push(...items)
    if (items.length === 0 || rows.length >= totalCount) return rows
  }
}
