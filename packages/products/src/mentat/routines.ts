import { z } from "zod"

import { fromEach, listOf, type ProductRoutine } from "../routines.ts"
import type { CallTool } from "../tools.ts"

/** The most rows Mentat puts on one page. */
const PAGE_SIZE = 200

const pageSchema = z.object({ items: z.array(z.object({ id: z.uuid(), name: z.string() })), totalCount: z.int() })
const routinesSchema = listOf(z.object({ id: z.uuid(), name: z.string(), schedule: z.string(), timeZone: z.string(), isEnabled: z.boolean() }))

/** Mentat lists routines one project at a time, and projects one portfolio at a time. */
export async function readMentatRoutines(call: CallTool): Promise<ProductRoutine[]> {
  const portfolios = await allPages(call, "list_portfolios", {})
  const projects = await fromEach(portfolios, ({ id }) => allPages(call, "list_projects", { portfolioId: id }))
  return fromEach(projects, async ({ id, name }) => {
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
