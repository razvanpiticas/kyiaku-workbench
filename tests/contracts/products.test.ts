import {
  accountIn, callTool, checkAgentAccess, listTools, PRODUCTS, readProjects, readRoutines, renewGrant, requestGrant,
} from "@workbench/products"
import { expect, test } from "vitest"

import { MEMBER_ID, ProductRealm } from "../fixtures/product-realm.ts"

const PRODUCTS_FOR_AGENTS = PRODUCTS.filter(({ agentAccess }) => agentAccess).map(({ id }) => id)

function realm(id: string) {
  const fake = new ProductRealm(id)
  const access = fake.product.agentAccess
  if (!access) throw new Error(`${id} gives agents no access`)
  const check = (accessToken: string) =>
    checkAgentAccess(access, { accessToken, version: "1", fetch: fake.fetch, signal: AbortSignal.timeout(5000) })
  const routines = () => readRoutines(access, options())
  const connect = async (answer: Record<string, string> = {}) => {
    const request = await requestGrant(access, { again: false, fetch: fake.fetch })
    return request.finish(new URLSearchParams({ code: "code", state: request.state, iss: access.issuer, ...answer }))
  }
  const options = () => ({ accessToken: "token", version: "1", fetch: fake.fetch, signal: AbortSignal.timeout(5000) })
  return { fake, product: { agentAccess: access, agentActions: fake.product.agentActions }, access, check, connect, routines, options }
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

test("a site's token names its account, and one that can't be read names nobody", async () => {
  const { fake } = realm("mentat")
  fake.member = "member"
  const { accessToken } = await (await fake.fetch(fake.product.session)).json() as { accessToken: string }
  expect(accountIn(accessToken)?.id).toBe(MEMBER_ID)
  for (const token of ["", "opaque", "header.%%%.signature", `header.${btoa("{}")}.signature`]) expect(accountIn(token)).toBeUndefined()
})

test("a lost connection isn't a refusal", async () => {
  const { access } = realm("fuseki")
  const lost = () => Promise.reject(new TypeError("offline"))
  await expect(checkAgentAccess(access, { accessToken: "token", version: "1", fetch: lost, signal: AbortSignal.timeout(5000) })).rejects.toThrow()
})

const NIGHTLY = { name: "Nightly", schedule: "0 2 * * *", timeZone: "Europe/Bucharest", isEnabled: true }

test.each(PRODUCTS_FOR_AGENTS)("%s: routines come from every project, in order and with reads alone", async id => {
  const { fake, routines } = realm(id)
  expect(await routines()).toEqual([])
  // More projects than one page, and than are asked at once.
  fake.pageSize = 3
  fake.routines = Array.from({ length: 8 }, (_, index) => ({ ...NIGHTLY, project: `Project ${index}`, isEnabled: index !== 1 }))
  const found = await routines()
  if (found === "denied") throw new Error("Denied")
  expect(found.map(({ project }) => project)).toEqual(fake.routines.map(({ project }) => project))
  expect(new Set(found.map(routine => routine.id)).size).toBe(8)
  expect(found[1]).toEqual({ ...NIGHTLY, project: "Project 1", isEnabled: false, id: expect.any(String) })
  expect(new Set(fake.calls.flatMap(({ tool }) => tool ?? []))).toEqual(new Set([...id === "mentat" ? ["list_portfolios"] : [], "list_projects", "list_routines"]))
})

test("fuseki: an archived project has no routines to run", async () => {
  const { fake, routines } = realm("fuseki")
  fake.routines = [{ ...NIGHTLY, project: "Old" }, { ...NIGHTLY, project: "Current" }]
  fake.archived = "Old"
  expect(await routines()).toMatchObject([{ project: "Current" }])
})

test.each(PRODUCTS_FOR_AGENTS)("%s: a project that nobody works in any more is listed as closed", async id => {
  const { fake, access, options } = realm(id)
  const [open, closed] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]
  fake.projects = [{ id: open, name: "Open", records: [] }, { id: closed, name: "Old", records: [], closed: true }]
  expect(await readProjects(access, options())).toEqual([{ id: open, name: "Open" }, { id: closed, name: "Old", closed: true }])
})

test.each(PRODUCTS_FOR_AGENTS)("%s: a refused or failed read never looks like an empty list", async id => {
  const { fake, routines } = realm(id)
  fake.routines = [{ ...NIGHTLY, project: "Project" }]
  fake.brokenTool = "list_routines"
  await expect(routines()).rejects.toThrow("list_routines answered UPSTREAM_UNAVAILABLE")
  fake.agent = "noOrganisation"
  expect(await routines()).toBe("denied")
})

test.each(PRODUCTS_FOR_AGENTS)("%s: an agent is offered the reads and changes on the list, and no tool that the product added since", async id => {
  const { fake, product, options } = realm(id)
  const tools = await listTools(product, options())
  if (tools === "denied") throw new Error("Denied")
  const mentat = id === "mentat"
  const deletion = mentat ? "delete_entry" : "delete_work_item"
  expect(tools.filter(({ reads }) => !reads).map(({ name }) => name)).toEqual([...fake.changes, deletion])
  // The delete takes only what the member will see, whatever else the product's own tool takes.
  const offered = tools.filter(({ deletes }) => deletes)
  expect(offered.map(({ name }) => name)).toEqual([deletion])
  expect(offered[0]?.inputSchema).toMatchObject({ properties: { request: { additionalProperties: false, required: mentat ? ["projectId", "entryId", "canvasVersion"] : ["referenceCode"] } } })
  fake.mayDelete = false
  expect(await listTools(product, options())).toEqual(tools.filter(({ deletes }) => !deletes))
  expect(tools.filter(({ reads }) => reads).map(({ name }) => name).sort()).toEqual([
    ...mentat ? ["get_history"] : [], "get_insight", "get_work_item", ...mentat ? ["list_portfolios"] : [], "list_projects", "list_routines", "list_work_items", "server_info",
  ])
  for (const name of ["delete_entry", "delete_work_item", "close_sprint", "create_routine", "purge", "get_access_token"]) {
    const tool = { name, description: "", inputSchema: {}, reads: true }
    expect(() => callTool(product, tool, {}, options())).toThrow("isn't for agents")
  }
  expect(fake.calls.flatMap(({ tool }) => tool ?? [])).toEqual([])
})

test.each(PRODUCTS_FOR_AGENTS)("%s: an answer, the product's own refusal and a denial stay apart", async id => {
  const { fake, product, access, options } = realm(id)
  fake.projects = [{ id: "ONE", name: "One", records: ["first"] }, { id: "TWO", name: "Two", records: ["hidden"], forbidden: true }]
  const tool = { name: "list_work_items", description: "", inputSchema: {}, reads: true }
  const read = (project: string) => callTool(product, tool, { request: { [access.projectField]: project } }, options())
  expect(await read("ONE")).toEqual({ refused: false, answer: { records: ["first"] } })
  expect(await read("NONE")).toMatchObject({ refused: true, answer: { code: "CONFLICT" } })
  expect(await read("TWO")).toBe("denied")
  for (const agent of ["noPermission", "forbidden", "noOrganisation"] as const) {
    fake.agent = agent
    expect(await read("ONE")).toBe("denied")
    expect(await readProjects(access, options())).toBe("denied")
  }
  fake.agent = "noPermission"
  expect(await listTools(product, options())).toBe("denied")
})
