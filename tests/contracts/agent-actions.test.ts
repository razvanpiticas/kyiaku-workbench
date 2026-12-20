import { readFileSync } from "node:fs"
import { join } from "node:path"

import { maySend, mayUseTool, PRODUCTS } from "@workbench/products"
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
}> = {
  mentat: {
    withheld: [...ARTICLE_DRAFTS, ...SCANNER],
    changes: ["add_entry", "delete_entry", "update_entry"],
    requests: [
      `POST ${MENTAT}/projects/*/entries`, `PATCH ${MENTAT}/projects/*/entries/*`, `PUT ${MENTAT}/projects/*/entries/*/status`,
      `DELETE ${MENTAT}/projects/*/entries/*`, `PUT ${MENTAT}/me/selection`, "POST mentat.business/api/auth/session",
    ],
  },
  fuseki: {
    withheld: ARTICLE_DRAFTS,
    changes: ["add_comment", "create_work_item", "delete_work_item", "move_work_item", "transition_work_item", "update_work_item"],
    requests: [
      `POST ${FUSEKI}/projects/*/work-items`, `PATCH ${FUSEKI}/work-items/*`, `POST ${FUSEKI}/work-items/*/comments`,
      `POST ${FUSEKI}/work-items/*/transition`, `PATCH ${FUSEKI}/work-items/*/rank`, `DELETE ${FUSEKI}/work-items/*`, "POST fuseki.dev/api/auth/session",
    ],
  },
  benevox: {
    withheld: SURFACE["benevox"]?.reads ?? [],
    changes: [],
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
  const passing = surface.requests.filter(request => {
    const [method = "", address = ""] = request.replaceAll("*", "1").split(" ")
    return maySend(product, { method, url: `https://${address}` })
  })
  expect(passing.sort()).toEqual([...decided.requests].sort())
  // The agents' own questions say more about a tool that takes something away.
  expect(agentActions.changes.filter(({ tool, deletes }) => deletes !== (/^(delete|remove|purge)_/.test(tool) || undefined))).toEqual([])

  // Nothing on the list is a misspelling or something the product no longer has.
  expect(agentActions.reads.filter(name => !surface.reads.includes(name))).toEqual([])
  expect(agentActions.changes.map(({ tool }) => tool).filter(name => !surface.writes.includes(name))).toEqual([])
  const listed = [...agentActions.background, ...agentActions.changes.flatMap(({ requests }) => requests)]
  expect(listed.filter(request => !surface.requests.includes(request))).toEqual([])
})
