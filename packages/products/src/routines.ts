import { z } from "zod"

/** A routine as its product keeps it. Nothing in it says on which computer it runs. */
export interface ProductRoutine {
  readonly id: string
  readonly project: string
  readonly name: string
  /** Five cron fields, read in `timeZone`. */
  readonly schedule: string
  readonly timeZone: string
  /** The product's own switch, for everyone in the project. */
  readonly isEnabled: boolean
}

/** Projects asked at the same time, so a large organisation doesn't flood its product. */
const AT_ONCE = 6

/** An answer that is a bare list. Over older versions of the protocol, which allow only objects, the servers wrap it. */
export function listOf<Row extends z.ZodType>(row: Row) {
  const rows = z.array(row)
  return z.union([rows, z.object({ result: rows }).transform(({ result }) => result)])
}

/** Asks for each project's own list, and keeps the projects' order. */
export async function fromEach<Project, Row>(projects: readonly Project[], read: (project: Project) => Promise<readonly Row[]>): Promise<Row[]> {
  const rows: Row[] = []
  for (let start = 0; start < projects.length; start += AT_ONCE) {
    rows.push(...(await Promise.all(projects.slice(start, start + AT_ONCE).map(read))).flat())
  }
  return rows
}
