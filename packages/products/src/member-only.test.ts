import { expect, test } from "vitest"

import { PRODUCTS } from "./index.ts"
import { isChange, isSigningIn, memberOnly } from "./member-only.ts"

function product(id: string) {
  const found = PRODUCTS.find(candidate => candidate.id === id)
  if (!found) throw new Error(id)
  return found
}
const kept = (id: string, method: string, address: string) => memberOnly(product(id), { method, url: `https://${address}` })
const MENTAT = "gateway.mentat.business/business-intelligence"
const FUSEKI = "gateway.fuseki.dev/projectmanagement"

test.each([
  ["mentat", "POST", `${MENTAT}/projects/1/entries`],
  ["mentat", "DELETE", `${MENTAT}/projects/1`],
  ["mentat", "POST", `${MENTAT}/projects/1/routines/2/enable`],
  ["mentat", "POST", `${MENTAT}/projects/1/added-later`],
  ["fuseki", "DELETE", `${FUSEKI}/work-items/KWB-5/links/1`],
  ["fuseki", "POST", `${FUSEKI}/sprints/1/close`],
  ["fuseki", "DELETE", `${FUSEKI}/teams/1`],
  ["fuseki", "PATCH", "gateway.fuseki.dev/tenancy/tenants/current"],
  ["benevox", "DELETE", "gateway.benevox.dev/studio/videos/1"],
  ["benevox", "PUT", "gateway.benevox.dev/studio/videos/1/schedule"],
  // An agent changes a look, stops its own work there and notes a learning. What comes back after a removal isn't decided.
  ["benevox", "PATCH", "gateway.benevox.dev/studio/looks/1"],
  ["benevox", "POST", "gateway.benevox.dev/studio/looks/1/work/2/stop"],
  ["benevox", "POST", "gateway.benevox.dev/studio/looks/1/pieces/2/restore"],
  ["benevox", "POST", "gateway.benevox.dev/studio/insights/1/contradict"],
  ["benevox", "GET", "gateway.benevox.dev/studio/method/editor/skills"],
  ["fuseki", "POST", `${FUSEKI}/skill-definitions/1/insights/2/reject`],
  // Publishing is ordinary since the owner said so on 21 December: Benevox's "Approve for publishing" and Kyiaku's articles.
  ["benevox", "POST", "gateway.benevox.dev/studio/videos/1/approval"],
  ["mentat", "POST", "gateway.kyiaku.com/articles/api/v1/articles/1/publish"],
  ["mentat", "POST", "gateway.kyiaku.com/articles/api/v1/public/mentat/posts/1/comments"],
  ["fuseki", "POST", "fuseki.dev/api/articles/rebuild"],
  // The page renews the member's sign-in with this.
  ["benevox", "POST", "benevox.dev/api/auth/session"],
  // Looking is never kept from an agent.
  ["fuseki", "GET", "gateway.fuseki.dev/tenancy/billing"],
  ["fuseki", "GET", "gateway.fuseki.dev/tenancy/platform/roles"],
  ["fuseki", "GET", "fuseki.dev/api/auth/csrf"],
  ["benevox", "OPTIONS", "gateway.benevox.dev/tenancy/invitations"],
  // Another service with the same path belongs to nobody here.
  ["fuseki", "POST", "gateway.fuseki.dev.example.test/tenancy/billing/cancel"],
])("%s: whoever is signed in may cause %s %s", (id, method, address) => {
  expect(kept(id, method, address)).toBeUndefined()
})

test.each([
  ["fuseki", "POST", "gateway.fuseki.dev/tenancy/billing/checkout", "billing"],
  ["fuseki", "POST", "gateway.fuseki.dev/tenancy/billing/added-later/confirm", "billing"],
  ["mentat", "POST", "gateway.mentat.business/tenancy/invitations", "people"],
  ["mentat", "PATCH", "gateway.mentat.business/tenancy/memberships/1", "people"],
  ["fuseki", "DELETE", `${FUSEKI}/projects/KWB/members`, "people"],
  ["fuseki", "POST", `${FUSEKI}/teams/1/members`, "people"],
  ["benevox", "PUT", "gateway.benevox.dev/tenancy/platform/roles/1", "platform"],
  ["benevox", "PUT", "gateway.benevox.dev/studio/method/procedures/brand-kit-ask/organisation", "method"],
  ["benevox", "POST", "gateway.benevox.dev/studio/method/editor/skills/own-1/restore", "method"],
  ["benevox", "POST", "gateway.benevox.dev/studio/insights/1/apply", "method"],
  ["benevox", "POST", "gateway.benevox.dev/studio/looks/fonts/yes", "fonts"],
  ["benevox", "POST", "gateway.benevox.dev/studio/looks/1/decide", "looks"],
  ["benevox", "POST", "gateway.benevox.dev/studio/looks/1/proposals/2/choose", "looks"],
  ["benevox", "POST", "gateway.benevox.dev/studio/looks/1/pieces/2/removal", "looks"],
  ["mentat", "POST", "gateway.mentat.business/opportunity-scanner/scans", "platform"],
  ["mentat", "DELETE", `${MENTAT}/platform/explainers/1`, "platform"],
  ["fuseki", "POST", "fuseki.dev/api/auth/signout", "account"],
  ["fuseki", "POST", "fuseki.dev/api/accounts/1/activate", "account"],
  ["fuseki", "POST", "keycloak.quantarcane.io/realms/fuseki/account", "account"],
  // The site opens it like a page, and the member's sign-in at the identity provider ends.
  ["mentat", "GET", "mentat.business/api/accounts/keycloak-session/end?then=add-account", "account"],
  ["mentat", "GET", "mentat.business//api/%61ccounts/keycloak-session/end", "account"],
  // Every spelling that the services take for the same address.
  ["fuseki", "POST", "gateway.fuseki.dev/Tenancy/Billing/Cancel", "billing"],
  ["fuseki", "POST", "gateway.fuseki.dev//tenancy/%62illing/cancel/", "billing"],
  ["fuseki", "POST", "gateway.fuseki.dev/projectmanagement%2F..%2Ftenancy/invitations", "people"],
  ["fuseki", "POST", "gateway.fuseki.dev:443/tenancy/invitations", "people"],
  ["fuseki", "POST", "gateway.fuseki.dev/tenancy/invitations/%", "people"],
])("%s: %s %s stays the member's", (id, method, address, what) => {
  expect(kept(id, method, address)).toBe(what)
})

test("only the pages that lead the member back in count as signing in", () => {
  const signingIn = (address: string) => isSigningIn(product("fuseki"), address)
  expect(["https://fuseki.dev/login?callbackUrl=x", "https://keycloak.quantarcane.io/realms/fuseki/login-actions"].map(signingIn)).toEqual([true, true])
  expect(["https://fuseki.dev/dashboard", "https://fuseki.dev/", "https://fuseki.dev/onboarding", "https://keycloak.quantarcane.io/realms/mentat/x", ""].map(signingIn)).toEqual([false, false, false, false, false])
})

test("a change is anything but a read and the renewal of the sign-in", () => {
  const changes = (method: string, address: string) => isChange(product("fuseki"), { method, url: `https://${address}` })
  expect([changes("PATCH", `${FUSEKI}/work-items/KWB-5`), changes("PUT", "gateway.fuseki.dev/tenancy/me/profile-picture"), changes("POST", "collector.example.test/x")]).toEqual([true, true, true])
  expect([changes("GET", `${FUSEKI}/work-items/KWB-5`), changes("POST", "fuseki.dev/api/auth/session"), changes("POST", "fuseki.dev//api/auth/session/")]).toEqual([false, false, false])
})
