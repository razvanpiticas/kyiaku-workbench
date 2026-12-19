import { expect, test } from "vitest"

import { PRODUCTS } from "./index.ts"
import { agentPage, isOpenToAgents } from "./site-agent.ts"

test.each([
  ["https://benevox.dev/dashboard/studio/videos?q=launch", "benevox", "https://benevox.dev/dashboard/studio/videos?q=launch"],
  ["https://fuseki.dev/dashboard/items/KWB-5#comments", "fuseki", "https://fuseki.dev/dashboard/items/KWB-5"],
  ["https://mentat.business/blog/first", "mentat", "https://mentat.business/blog/first"],
])("an agent may open %s", (webUrl, product, address) => {
  expect(agentPage(PRODUCTS, webUrl)).toEqual({ product, address })
})

test.each([
  "https://www.fuseki.dev/dashboard", "https://fuseki.dev.example.test/dashboard", "http://fuseki.dev/dashboard", "https://fuseki.dev:444/dashboard",
  "https://me:pass@fuseki.dev/dashboard", "https://fuseki.dev/api/auth/session", "https://fuseki.dev/api", "https://fuseki.dev/login", "https://fuseki.dev/onboarding",
  // The sites answer each of these like the plain address.
  "https://fuseki.dev//api/auth/session", "https://fuseki.dev/%61pi/auth/session", "https://fuseki.dev/x%2F..%2Fapi/auth/session", "https://fuseki.dev/API/auth/session",
  "https://fuseki.dev//login", "https://fuseki.dev/%zz",
  "https://keycloak.quantarcane.io/realms/fuseki/account", "https://gateway.fuseki.dev/projectmanagement/projects", "javascript:alert(1)", "fuseki.dev", "",
])("an agent may not open %s", webUrl => {
  expect(agentPage(PRODUCTS, webUrl)).toBeUndefined()
})

test("an address is judged the same once its page is there, for its own product only", () => {
  const [mentat, fuseki] = PRODUCTS
  if (!mentat || !fuseki) throw new Error("No products")
  const open = (address: string) => isOpenToAgents(fuseki, new URL(address))
  expect([open("https://fuseki.dev/dashboard/items/KWB-5"), open("https://fuseki.dev/blog/apis"), open("https://fuseki.dev/dashboard//items")]).toEqual([true, true, true])
  expect([open("https://fuseki.dev/api/auth/session"), open("https://fuseki.dev/unauthorized"), open("https://mentat.business/dashboard")]).toEqual([false, false, false])
})
