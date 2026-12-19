import { readFileSync } from "node:fs"
import { join } from "node:path"

import { deletionIn, maySend, mayUseTool, PRODUCTS } from "@workbench/products"
import { expect, test } from "vitest"

interface Surface {
  /** Tools the product marks as read-only. */
  readonly reads: readonly string[]
  readonly writes: readonly string[]
  /** Every request that changes something, with * in place of an id. */
  readonly requests: readonly string[]
}

/** All that the products offer, read from their own code on 2026-12-19. A new tool or route goes in here first. */
const SURFACE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "product-surface.json"), "utf8")) as Record<string, Surface>

const ARTICLE_DRAFTS = ["check_article", "get_article", "get_wiki_tree", "list_articles"]
const SCANNER = ["find_item", "get_scanner_status", "get_world_scan_operation", "get_world_scan_procedure", "read_scan_inputs", "sectors_due"]
const MENTAT = "gateway.mentat.business/business-intelligence"
const FUSEKI = "gateway.fuseki.dev/projectmanagement"

/** What somebody decided about the surface. Everything beside `changes`, `requests` and the other reads is refused. */
const DECIDED: Record<string, {
  readonly withheld: readonly string[], readonly changes: readonly string[], readonly requests: readonly string[]
  /** The tool and the requests that only ask the member. */
  readonly deletes: readonly [tool: string | undefined, ...requests: string[]]
}> = {
  mentat: {
    withheld: [...ARTICLE_DRAFTS, ...SCANNER],
    changes: ["add_entry", "update_entry"],
    deletes: ["delete_entry", `DELETE ${MENTAT}/projects/*/entries/*`],
    requests: [
      `POST ${MENTAT}/projects/*/entries`, `PATCH ${MENTAT}/projects/*/entries/*`, `PUT ${MENTAT}/projects/*/entries/*/status`,
      `PUT ${MENTAT}/me/selection`, "POST mentat.business/api/auth/session",
    ],
  },
  fuseki: {
    withheld: ARTICLE_DRAFTS,
    changes: ["add_comment", "create_work_item", "move_work_item", "transition_work_item", "update_work_item"],
    deletes: ["delete_work_item", `DELETE ${FUSEKI}/work-items/*`],
    requests: [
      `POST ${FUSEKI}/projects/*/work-items`, `PATCH ${FUSEKI}/work-items/*`, `POST ${FUSEKI}/work-items/*/comments`,
      `POST ${FUSEKI}/work-items/*/transition`, `PATCH ${FUSEKI}/work-items/*/rank`, "POST fuseki.dev/api/auth/session",
    ],
  },
  benevox: {
    withheld: SURFACE["benevox"]?.reads ?? [],
    changes: [],
    deletes: [undefined],
    requests: ["PUT gateway.benevox.dev/studio/me/selection", "POST benevox.dev/api/auth/session"],
  },
}

test.each(PRODUCTS.map(product => [product.id, product] as const))("%s: every tool and every writing request is on the list or refused", (id, product) => {
  const { agentActions } = product
  const surface = SURFACE[id]
  const decided = DECIDED[id]
  if (!surface || !decided) throw new Error(`Nobody decided about ${id}`)
  expect([surface.reads.length, surface.requests.length].every(count => count > 30)).toBe(true)

  // A read that is neither offered nor withheld fails here, so nobody can overlook it.
  expect(surface.reads.filter(name => !mayUseTool(agentActions, name, true))).toEqual([...decided.withheld].sort())
  expect(surface.writes.filter(name => mayUseTool(agentActions, name, false))).toEqual(decided.changes)
  const passes = (check: typeof maySend | typeof deletionIn, of: string) => {
    const [method = "", address = ""] = of.split(" ")
    return Boolean(check(product, { method, url: `https://${address}` }))
  }
  const passing = surface.requests.filter(request => passes(maySend, request.replaceAll("*", "1")))
  expect(passing.sort()).toEqual([...decided.requests].sort())

  // Every other delete stays refused, and these only ask the member.
  const [tool, ...requests] = decided.deletes
  expect(agentActions.deletion?.tool).toBe(tool)
  const id1 = id === "fuseki" ? "KWB-1" : "11111111-1111-4111-8111-111111111111"
  expect(surface.requests.filter(request => passes(deletionIn, request.replaceAll("*", id1)))).toEqual(requests)
  expect(surface.writes.filter(name => name === tool)).toHaveLength(tool === undefined ? 0 : 1)

  // Nothing on the list is a misspelling or something the product no longer has.
  expect(agentActions.reads.filter(name => !surface.reads.includes(name))).toEqual([])
  expect(agentActions.changes.map(({ tool }) => tool).filter(name => !surface.writes.includes(name))).toEqual([])
  const listed = [...agentActions.background, ...agentActions.changes.flatMap(({ requests }) => requests)]
  expect(listed.filter(request => !surface.requests.includes(request))).toEqual([])
})
