import { expect, test } from "vitest"

import { isSigningIn, maySend, mayUseTool } from "./agent-actions.ts"
import { PRODUCTS } from "./index.ts"

function product(id: string) {
  const found = PRODUCTS.find(candidate => candidate.id === id)
  if (!found) throw new Error(id)
  return found
}
const sends = (id: string, method: string, address: string) => maySend(product(id), { method, url: `https://${address}` })
const MENTAT = "gateway.mentat.business/business-intelligence"
const FUSEKI = "gateway.fuseki.dev/projectmanagement"

test("a reading tool needs the product's mark and a place on the list, and a change only its place", () => {
  const { agentActions } = product("fuseki")
  expect(mayUseTool(agentActions, "get_work_item", true)).toBe(true)
  expect(mayUseTool(agentActions, "get_work_item", false)).toBe(false)
  expect(mayUseTool(agentActions, "update_work_item", false)).toBe(true)
  // Whatever a product adds later, or says about a tool that takes something away.
  for (const name of ["get_access_token", "delete_comment", "close_sprint", "toString", ""]) expect(mayUseTool(agentActions, name, true)).toBe(false)
})

test.each([
  ["mentat", "POST", `${MENTAT}/projects/8d1f0b1e-0000-4000-8000-000000000001/entries`],
  ["mentat", "PATCH", `${MENTAT}/projects/1/entries/2`],
  ["mentat", "DELETE", `${MENTAT}/projects/1/entries/2`],
  ["fuseki", "PATCH", `${FUSEKI}/work-items/KWB-5`],
  ["fuseki", "DELETE", `${FUSEKI}/work-items/KWB-5`],
  ["fuseki", "POST", `${FUSEKI}/work-items/KWB-5/comments?from=page`],
  ["fuseki", "GET", "gateway.fuseki.dev/tenancy/billing"],
  ["benevox", "HEAD", "benevox.dev/dashboard"],
  ["benevox", "OPTIONS", "gateway.benevox.dev/studio/videos/1"],
  // The page renews its sign-in and remembers the channel with these.
  ["benevox", "POST", "benevox.dev/api/auth/session"],
  ["benevox", "PUT", "gateway.benevox.dev/studio/me/selection"],
])("%s: an agent may cause %s %s", (id, method, address) => {
  expect(sends(id, method, address)).toBe(true)
})

test.each([
  ["mentat", "DELETE", `${MENTAT}/projects/1`],
  ["mentat", "DELETE", `${MENTAT}/projects/1/entries/2/attachments/3`],
  ["mentat", "DELETE", `${MENTAT}/projects/1/hypotheses/2`],
  ["fuseki", "DELETE", `${FUSEKI}/work-items/KWB-5/links/1`],
  ["fuseki", "DELETE", `${FUSEKI}/work-items/KWB-5%2F..`],
  ["fuseki", "DELETE", "gateway.fuseki.dev.example.test/projectmanagement/work-items/KWB-5"],
  ["benevox", "DELETE", "gateway.benevox.dev/studio/videos/1"],
  ["mentat", "PATCH", `${MENTAT}/projects/1/charter-documents/2`],
  ["mentat", "POST", `${MENTAT}/projects/1/routines/2/enable`],
  ["mentat", "PUT", `${MENTAT}/projects/1/goals/2`],
  ["mentat", "POST", "gateway.kyiaku.com/articles/api/v1/comments/1/approve"],
  ["benevox", "PUT", "gateway.benevox.dev/studio/videos/1/identity"],
  // The same change under another method, host, port, depth or spelling isn't the one on the list.
  ["fuseki", "PUT", `${FUSEKI}/work-items/KWB-5`],
  ["fuseki", "PATCH", "gateway.fuseki.dev.example.test/projectmanagement/work-items/KWB-5"],
  ["fuseki", "PATCH", "gateway.fuseki.dev:444/projectmanagement/work-items/KWB-5"],
  ["fuseki", "PATCH", `${FUSEKI}/work-items/KWB-5/`],
  ["fuseki", "PATCH", `${FUSEKI}/work-items/`],
  ["fuseki", "PATCH", `${FUSEKI}/work-items/KWB-5%2F..%2F..%2Fprojects%2FKWB`],
  ["fuseki", "POST", `${FUSEKI}/projects/KWB/work-items/batch`],
  ["fuseki", "POST", "fuseki.dev/api/auth/signout"],
  ["mentat", "POST", "mentat.business/api/auth/signin/keycloak"],
  ["mentat", "POST", "collector.example.test/anything"],
  // The site opens it like a page, and the member's sign-in at the identity provider ends.
  ["mentat", "GET", "mentat.business/api/accounts/keycloak-session/end?then=add-account"],
  ["mentat", "GET", "mentat.business//api/%61ccounts/keycloak-session/end"],
])("%s: %s %s is the member's", (id, method, address) => {
  expect(sends(id, method, address)).toBe(false)
})

test("an ordinary change over an open connection isn't one", () => {
  expect(maySend(product("fuseki"), { method: "PATCH", url: `http://${FUSEKI}/work-items/KWB-5` })).toBe(false)
})

test("only the pages that lead the member back in count as signing in", () => {
  const signingIn = (address: string) => isSigningIn(product("fuseki"), address)
  expect(["https://fuseki.dev/login?callbackUrl=x", "https://keycloak.quantarcane.io/realms/fuseki/login-actions"].map(signingIn)).toEqual([true, true])
  expect(["https://fuseki.dev/dashboard", "https://fuseki.dev/", "https://fuseki.dev/onboarding", "https://keycloak.quantarcane.io/realms/mentat/x", ""].map(signingIn)).toEqual([false, false, false, false, false])
})
