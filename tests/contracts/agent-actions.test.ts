import { readFileSync } from "node:fs"
import { join } from "node:path"

import { maySend, PRODUCTS } from "@workbench/products"
import { expect, test } from "vitest"

/** Every request of each site that changes something, read from the products' own code on 2026-12-19, with * in place of an id. A new one goes in here first. */
const SURFACE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "site-requests.json"), "utf8")) as Record<string, readonly string[]>

const MENTAT = "gateway.mentat.business/business-intelligence"
const FUSEKI = "gateway.fuseki.dev/projectmanagement"

/** What an agent may make a site send. Everything else is refused. */
const DECIDED: Record<string, readonly string[]> = {
  mentat: [
    `POST ${MENTAT}/projects/*/entries`, `PATCH ${MENTAT}/projects/*/entries/*`, `PUT ${MENTAT}/projects/*/entries/*/status`,
    `DELETE ${MENTAT}/projects/*/entries/*`, `PUT ${MENTAT}/me/selection`, "POST mentat.business/api/auth/session",
  ],
  fuseki: [
    `POST ${FUSEKI}/projects/*/work-items`, `PATCH ${FUSEKI}/work-items/*`, `POST ${FUSEKI}/work-items/*/comments`,
    `POST ${FUSEKI}/work-items/*/transition`, `PATCH ${FUSEKI}/work-items/*/rank`, `DELETE ${FUSEKI}/work-items/*`, "POST fuseki.dev/api/auth/session",
  ],
  benevox: ["PUT gateway.benevox.dev/studio/me/selection", "POST benevox.dev/api/auth/session"],
}

test.each(PRODUCTS.map(product => [product.id, product] as const))("%s: every writing request of the site is on the list or refused", (id, product) => {
  const [requests, decided] = [SURFACE[id], DECIDED[id]]
  if (!requests || !decided) throw new Error(`Nobody decided about ${id}`)
  expect(requests.length).toBeGreaterThan(30)
  const passing = requests.filter(request => {
    const [method = "", address = ""] = request.replaceAll("*", "1").split(" ")
    return maySend(product, { method, url: `https://${address}` })
  })
  expect(passing.sort()).toEqual([...decided].sort())
  // Nothing on the list is a misspelling or something the site no longer sends.
  const { background, changes } = product.agentActions
  expect([...background, ...changes].filter(request => !requests.includes(request))).toEqual([])
})
