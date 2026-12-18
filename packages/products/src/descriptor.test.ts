import { expect, test } from "vitest"

import { mayOpen } from "./descriptor.ts"
import { PRODUCTS } from "./index.ts"
import { mentat } from "./mentat/descriptor.ts"

test.each([
  "https://mentat.business/dashboard?project=1",
  "https://keycloak.quantarcane.io/realms/mentat/protocol/openid-connect/auth",
])("opens %s", address => expect(mayOpen(mentat, address)).toBe(true))

test.each([
  "http://mentat.business/",
  "https://mentat.business.example.test/",
  "https://mentat.business:8443/",
  "https://member@mentat.business/",
  "https://keycloak.quantarcane.io/realms/fuseki/protocol/openid-connect/auth",
  "https://keycloak.quantarcane.io/realms/mentat/../fuseki/",
  "https://accounts.google.com/",
  "file:///etc/passwd",
  "not an address",
])("refuses %s", address => expect(mayOpen(mentat, address)).toBe(false))

test("products never share a realm", () => {
  expect(new Set(PRODUCTS.map(({ id }) => id)).size).toBe(PRODUCTS.length)
  expect(new Set(PRODUCTS.map(({ identity }) => identity.path)).size).toBe(PRODUCTS.length)
})
