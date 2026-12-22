import { z } from "zod"

/** Owners asked at the same time, so a large organisation doesn't flood its product. */
const AT_ONCE = 6

/** An answer that is a bare list. Over older versions of the protocol, which allow only objects, the servers wrap it. */
export function listOf<Row extends z.ZodType>(row: Row) {
  const rows = z.array(row)
  return z.union([rows, z.object({ result: rows }).transform(({ result }) => result)])
}

/** Asks for each owner's own list, and keeps the owners' order. */
export async function fromEach<Owner, Row>(owners: readonly Owner[], read: (owner: Owner) => Promise<readonly Row[]>): Promise<Row[]> {
  const rows: Row[] = []
  for (let start = 0; start < owners.length; start += AT_ONCE) {
    rows.push(...(await Promise.all(owners.slice(start, start + AT_ONCE).map(read))).flat())
  }
  return rows
}
