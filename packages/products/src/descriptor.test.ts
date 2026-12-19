import { expect, test } from "vitest"

import { landingOf, mayOpen, providerOf } from "./descriptor.ts"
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

test.each([
  ["https://keycloak.quantarcane.io/realms/mentat/broker/google/login?client_id=1", "Google"],
  ["https://keycloak.quantarcane.io/realms/mentat/broker/github/login", "GitHub"],
  ["https://keycloak.quantarcane.io/realms/fuseki/broker/google/login", undefined],
  ["https://keycloak.quantarcane.io/realms/mentat/login-actions/authenticate", undefined],
  ["https://mentat.business/broker/google/login", undefined],
  ["not an address", undefined],
])("%s starts the sign-in of %s", (address, provider) => expect(providerOf(mentat, address)).toBe(provider))

test("products never share a realm", () => {
  expect(new Set(PRODUCTS.map(({ id }) => id)).size).toBe(PRODUCTS.length)
  expect(new Set(PRODUCTS.map(({ identity }) => identity.path)).size).toBe(PRODUCTS.length)
})

test.each([
  ["https://mentat.business/dashboard", "content"],
  ["https://mentat.business/dashboard/business-intelligence/entries/1?project=2", "content"],
  ["https://mentat.business/login?callbackUrl=https%3A%2F%2Fmentat.business%2Fdashboard", "passing"],
  ["https://mentat.business/onboarding", "noAccess"],
  ["https://mentat.business/unauthorized", "noAccess"],
  ["https://mentat.business/", "public"],
  ["https://mentat.business/dashboards", "public"],
  ["https://keycloak.quantarcane.io/realms/mentat/protocol/openid-connect/auth", "signIn"],
])("%s means %s", (address, landing) => expect(landingOf(mentat, new URL(address))).toBe(landing))
