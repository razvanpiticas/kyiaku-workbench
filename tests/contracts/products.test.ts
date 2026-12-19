import { checkAgentAccess, PRODUCTS, renewGrant, requestGrant } from "@workbench/products"
import { expect, test } from "vitest"

import { ProductRealm } from "../fixtures/product-realm.ts"

const PRODUCTS_FOR_AGENTS = PRODUCTS.filter(({ agentAccess }) => agentAccess).map(({ id }) => id)

function realm(id: string) {
  const fake = new ProductRealm(id)
  const access = fake.product.agentAccess
  if (!access) throw new Error(`${id} gives agents no access`)
  const check = (accessToken: string) =>
    checkAgentAccess(access, { accessToken, version: "1", fetch: fake.fetch, signal: AbortSignal.timeout(5000) })
  const connect = async (answer: Record<string, string> = {}) => {
    const request = await requestGrant(access, { again: false, fetch: fake.fetch })
    return request.finish(new URLSearchParams({ code: "code", state: request.state, iss: access.issuer, ...answer }))
  }
  return { fake, access, check, connect }
}

test("agents get access to Mentat and Fuseki only", () => {
  expect(PRODUCTS_FOR_AGENTS).toEqual(["mentat", "fuseki"])
})

test.each(PRODUCTS_FOR_AGENTS)("%s: the browser page names the registered client and address, and protects the answer", async id => {
  const { fake, access } = realm(id)
  const { url, state } = await requestGrant(access, { again: false, fetch: fake.fetch })
  const page = new URL(url)
  expect(`${page.origin}${page.pathname}`).toBe(`${access.issuer}/protocol/openid-connect/auth`)
  expect(Object.fromEntries(page.searchParams)).toEqual({
    response_type: "code",
    client_id: access.clientId,
    redirect_uri: access.callback,
    code_challenge_method: "S256",
    code_challenge: expect.stringMatching(/^[\w-]{43}$/),
    scope: "openid offline_access",
    state,
  })
  const again = await requestGrant(access, { again: true, fetch: fake.fetch })
  expect(new URL(again.url).searchParams.get("prompt")).toBe("login")
  expect(again.state).not.toBe(state)
})

test.each(PRODUCTS_FOR_AGENTS)("%s: a grant is redeemed, renewed and checked with free reads", async id => {
  const { fake, access, check, connect } = realm(id)
  const first = await connect()
  if (!first) throw new Error("No grant came back")
  expect(first.grant).toEqual({ refreshToken: "refresh-1", account: "agent@example.test" })
  const second = await renewGrant(access, first.grant, fake.fetch)
  expect(second?.grant.refreshToken).toBe("refresh-2")
  expect(await renewGrant(access, first.grant, fake.fetch)).toBeUndefined()
  expect(await check(second?.accessToken ?? "")).toBe("ready")
  expect(fake.calls.flatMap(({ tool }) => tool ?? [])).toEqual(["server_info", access.read.name])
})

test.each(PRODUCTS_FOR_AGENTS)("%s: an answer from another issuer is never redeemed", async id => {
  const { fake, connect } = realm(id)
  await expect(connect({ iss: "https://keycloak.quantarcane.io/realms/other" })).rejects.toThrow()
  expect(fake.calls.filter(({ url }) => url.endsWith("/token"))).toEqual([])
})

test("a refusal in the browser gives no grant", async () => {
  const { fake, access } = realm("mentat")
  const { finish } = await requestGrant(access, { again: false, fetch: fake.fetch })
  expect(await finish(new URLSearchParams({ error: "access_denied" }))).toBeUndefined()
})

test.each(["noPermission", "noOrganisation", "forbidden"] as const)("access is denied only when the product says so: %s", async agent => {
  const { fake, check } = realm("fuseki")
  fake.agent = agent
  expect(await check("token")).toBe("denied")
})

test("a lost connection isn't a refusal", async () => {
  const { access } = realm("fuseki")
  const lost = () => Promise.reject(new TypeError("offline"))
  await expect(checkAgentAccess(access, { accessToken: "token", version: "1", fetch: lost, signal: AbortSignal.timeout(5000) })).rejects.toThrow()
})
