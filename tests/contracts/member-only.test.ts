import { readFileSync } from "node:fs"
import { join } from "node:path"

import { memberOnly, PRODUCTS } from "@workbench/products"
import { expect, test } from "vitest"

/** Every request of each site that changes something, read from the products' own code on 2026-12-19, with * in place of an id. A new one goes in here first. */
const SURFACE = JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "site-requests.json"), "utf8")) as Record<string, readonly string[]>

/** The words in an address that say that only the member may cause it. A new one with such a word has to be named in the product's descriptor. */
const TELLING = /\/(billing|invitations|members|memberships|platform|admin|roles|permissions|publish|unpublish|approval|opportunity-scanner|articles|accounts|auth)(\/|$)/
/** Requests with such a word that are ordinary all the same, and why. */
const ORDINARY: Readonly<Record<string, string>> = {
  "POST mentat.business/api/auth/session": "renews the sign-in",
  "POST fuseki.dev/api/auth/session": "renews the sign-in",
  "POST benevox.dev/api/auth/session": "renews the sign-in",
  "POST gateway.mentat.business/business-intelligence/portfolios/*/inbox/*/approval/release": "answers an agent's question in the inbox",
  "POST gateway.mentat.business/business-intelligence/portfolios/*/inbox/*/approval/use": "answers an agent's question in the inbox",
}

test.each(PRODUCTS.map(product => [product.id, product] as const))("%s: exactly the requests of the few reserved areas stay the member's", (id, product) => {
  const requests = SURFACE[id]
  if (!requests) throw new Error(`Nobody listed the requests of ${id}`)
  expect(requests.length).toBeGreaterThan(30)
  const isKept = (request: string) => {
    const [method = "", address = ""] = request.replaceAll("*", "1").split(" ")
    return memberOnly(product, { method, url: `https://${address}` }) !== undefined
  }
  const kept = requests.filter(isKept)
  expect(kept).toEqual(requests.filter(request => TELLING.test(request) && !(request in ORDINARY)))
  // Nothing in the descriptor is a misspelling or something the site no longer sends.
  for (const pattern of Object.values(product.memberOnly).flat()) {
    const start = pattern.replace(/\/\*\*$/, "")
    expect(requests.some(request => request.includes(` ${start}`)), pattern).toBe(true)
  }
})
