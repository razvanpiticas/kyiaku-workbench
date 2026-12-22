import { z } from "zod"

import { fromEach } from "../lists.ts"
import type { ProductProject } from "../reads.ts"
import type { CallTool } from "../tool-server.ts"

/** The most rows Mentat puts on one page. */
const PAGE_SIZE = 200

/** Mentat stops all work in a project with one of these. It calls the others Active or AwaitingUnlock. */
const CLOSED: readonly (string | undefined)[] = ["Killed", "Archived"]

/** Portfolios come in the same pages, without a status. */
const pageSchema = z.object({ items: z.array(z.object({ id: z.uuid(), name: z.string(), status: z.string().optional() })), totalCount: z.int() })

/** Mentat lists projects one portfolio at a time. */
export async function readMentatProjects(call: CallTool): Promise<ProductProject[]> {
  const portfolios = await allPages(call, "list_portfolios", {})
  const projects = await fromEach(portfolios, ({ id }) => allPages(call, "list_projects", { portfolioId: id }))
  return projects.map(({ id, name, status }) => ({ id, name, ...(CLOSED.includes(status) && { closed: true }) }))
}

async function allPages(call: CallTool, tool: string, request: Readonly<Record<string, string>>) {
  const rows: z.infer<typeof pageSchema>["items"] = []
  for (let pageNumber = 1; ; pageNumber += 1) {
    const { items, totalCount } = pageSchema.parse(await call(tool, { request: { ...request, pageNumber, pageSize: PAGE_SIZE } }))
    rows.push(...items)
    if (items.length === 0 || rows.length >= totalCount) return rows
  }
}
