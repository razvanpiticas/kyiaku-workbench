import { duplexPair } from "node:stream"

import { Client } from "@modelcontextprotocol/client"
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { AccountNews } from "../../apps/desktop/src/application/account-news.ts"
import { Compare } from "../../apps/desktop/src/application/compare.ts"
import type { SavedChange } from "../../apps/desktop/src/application/reveal-change.ts"
import { LineTools } from "../../apps/desktop/src/infrastructure/access/line-tools.ts"
import { LineSource, projectOf } from "../../apps/desktop/src/infrastructure/access/product-source.ts"
import { ProductDesk } from "../../apps/desktop/src/presentation/product-desk.ts"
import { MEMBER, OTHER_MEMBER } from "../fixtures/product-realm.ts"
import { TestSite } from "../fixtures/site.ts"

const signal = new AbortController().signal
const saved = vi.fn<(change: SavedChange) => void>()
const changing = vi.fn()
const failed = vi.fn()
let site: TestSite
let desks: ProductDesk[]

beforeEach(async () => {
  saved.mockReset()
  changing.mockReset()
  failed.mockReset()
  desks = []
  site = await TestSite.create("fuseki")
  site.product.projects = [{ id: "KWB", name: "Workbench", records: ["First launch setup"] }]
})
afterEach(async () => {
  for (const desk of desks) await desk.close()
  await site.dispose()
})

const tools = (line = site.line) => new LineTools({ line, saved, changing, failed })
const call = (name: string, request: object) => tools().call(name, { request }, signal)
const read = () => call("list_work_items", { projectKey: "KWB" })
const used = (tool: string) => site.product.calls.filter(call => call.tool === tool)

/** An agent of one session at the product's tool server, over the same bytes as a real one. */
async function connect(line = site.line) {
  const [near, far] = duplexPair()
  const desk = new ProductDesk({ version: "1", news: new AccountNews(), failed, tools: tools(line) })
  desks.push(desk)
  desk.serve(far)
  const client = new Client({ name: "agent", version: "1" })
  const changed = vi.fn()
  client.setNotificationHandler("notifications/tools/list_changed", changed)
  await client.connect(new StdioServerTransport(near, near))
  const use = (name: string, request: object = {}) => client.request({ method: "tools/call", params: { name, arguments: { request } } })
  return { client, changed, use, names: async () => (await client.listTools()).tools.map(({ name }) => name) }
}

test("an agent has the product's own tools, words, answers and resources, and no sign-in of its own", async () => {
  const { client, use } = await connect()
  expect(client.getInstructions()).toBe("These tools act as the account that is signed in on the Fuseki tab of Workbench. Nothing here signs in by itself.\nThe own words of Fuseki.")
  expect(client.getServerCapabilities()).toEqual({ tools: { listChanged: true }, resources: {} })
  const { tools: listed } = await client.listTools()
  expect(listed).toEqual((await site.line.catalogue(signal))?.tools)
  // Nothing is held back, whatever it does. The agent's own questions are about that.
  expect(listed.map(({ name }) => name)).toEqual(expect.arrayContaining(["delete_work_item", "close_sprint", "purge", "get_access_token"]))
  expect(listed.find(({ name }) => name === "delete_work_item")?.annotations).toEqual({ readOnlyHint: false, destructiveHint: true })
  expect(await use("list_work_items", { projectKey: "KWB" })).toEqual({
    content: [{ type: "text", text: "{\"records\":[\"First launch setup\"]}" }], structuredContent: { records: ["First launch setup"] }, isError: false,
  })
  expect(await use("list_work_items", { projectKey: "NONE" })).toMatchObject({ isError: true, structuredContent: { code: "CONFLICT" } })
  expect((await client.listResources()).resources).toMatchObject([{ uri: "product://glossary" }])
  expect(await client.readResource({ uri: "product://glossary" })).toMatchObject({ contents: [{ text: "One meaning each." }] })
  expect(JSON.stringify(site.product.calls)).not.toContain("header.")
})

test("after a switch the next call acts as the new account, and its answer says so once, where the model reads it", async () => {
  const { use, changed, client } = await connect()
  const list = () => use("list_work_items", { projectKey: "KWB" })
  await list()
  site.signIn(OTHER_MEMBER)
  const notice = "The member switched the Fuseki account in Workbench from member@example.test to other@example.test. This answer is from other@example.test, and so is everything you do there from now on. What you read there before belongs to member@example.test."
  expect(await list()).toEqual({
    content: [{ type: "text", text: notice }, { type: "text", text: "{\"records\":[\"First launch setup\"]}" }],
    structuredContent: { workbenchNotice: notice, records: ["First launch setup"] }, isError: false,
  })
  expect(await list()).not.toHaveProperty("structuredContent.workbenchNotice")
  expect(used("list_work_items").map(({ account }) => account)).toEqual([MEMBER.id, OTHER_MEMBER.id, OTHER_MEMBER.id])
  // The other account may be offered other tools.
  await expect.poll(() => changed.mock.calls.length).toBeGreaterThan(0)
  expect(client.getServerVersion()?.name).toBe("Fuseki")
})

test("signed out, every tool says so in one sentence, the list stays, and all works again after signing in", async () => {
  const { use, names } = await connect()
  const before = await names()
  site.signIn(undefined)
  const reason = "Nobody is signed in to Fuseki. The member can sign in on its tab."
  for (const tool of ["list_work_items", "create_work_item", "delete_work_item"]) {
    expect(await use(tool, { projectKey: "KWB", title: "x" })).toEqual({ content: [{ type: "text", text: reason }], isError: true })
  }
  expect(await names()).toEqual(before)
  expect(site.product.changed).toEqual([])
  site.signIn(MEMBER)
  expect(await use("list_work_items", { projectKey: "KWB" })).toMatchObject({ isError: false, structuredContent: { records: ["First launch setup"] } })
})

test("an agent that started before anybody signed in gets the tools once somebody did", async () => {
  site.signIn(undefined)
  const { client, changed, names } = await connect()
  expect(client.getInstructions()).toContain("Nobody is signed in to Fuseki yet, so it offers no tools.")
  expect(await names()).toEqual([])
  expect((await client.listResources()).resources).toEqual([])
  site.signIn(MEMBER)
  await expect.poll(() => changed.mock.calls.length).toBe(1)
  expect(await names()).toContain("create_work_item")
})

test("the next start knows the tools before the product answered or anybody signed in, and nothing else is kept", async () => {
  await site.line.catalogue(signal)
  await expect.poll(async () => (await site.files()).includes("create_work_item")).toBe(true)
  expect(await site.files()).not.toMatch(/header\.|signature|Bearer/)
  site.signIn(undefined)
  const { names } = await connect(site.restarted())
  expect(await names()).toContain("create_work_item")
})

test("a session ends at once, whatever its agent still waits for and even if it stopped reading", async () => {
  const [near, far] = duplexPair()
  const desk = new ProductDesk({ version: "1", news: new AccountNews(), failed, tools: tools() })
  desk.serve(far)
  const client = new Client({ name: "agent", version: "1" }, { versionNegotiation: { mode: "auto" }, listChanged: { tools: { autoRefresh: false, onChanged: () => undefined } } })
  await client.connect(new StdioServerTransport(near, near))
  const reached = Promise.withResolvers<undefined>()
  site.meanwhile = () => {
    reached.resolve(undefined)
    return new Promise(() => undefined)
  }
  void client.request({ method: "tools/call", params: { name: "list_work_items", arguments: { request: { projectKey: "KWB" } } } }).catch(() => undefined)
  await reached.promise
  near.pause()
  far.write("x".repeat(1_000_000))
  await desk.close()
  expect(far.destroyed).toBe(true)
  near.destroy()
})

test("a list that couldn't be read is asked for again the next time", async () => {
  site.product.agent = "noOrganisation"
  expect(await site.line.catalogue(signal)).toBeUndefined()
  site.product.agent = "ready"
  expect((await site.line.catalogue(signal))?.tools.length).toBeGreaterThan(5)
})

test("each account has its own tools, on the tab and in a routine's run beside it", async () => {
  const offers = async (as?: string) => (await site.line.catalogue(signal, as))?.tools.some(({ name }) => name === "delete_work_item")
  expect(await offers()).toBe(true)
  site.parked = [OTHER_MEMBER]
  site.product.mayDelete = false
  expect(await offers(OTHER_MEMBER.id)).toBe(false)
  expect(await offers()).toBe(true)
  site.parked = [MEMBER]
  site.signIn(OTHER_MEMBER)
  expect(await offers()).toBe(false)
  expect(await offers(MEMBER.id)).toBe(true)
})

test("a change that began as one account is never finished as another", async () => {
  // The switch comes after the project was read, and before the read that the same work goes on with.
  await site.line.catalogue(signal)
  let requests = 0
  site.meanwhile = () => {
    requests += 1
    if (requests === 1) site.signIn(OTHER_MEMBER)
  }
  const result = await site.line.visit(signal, async ({ server, account }) => {
    await server.request("tools/call", { name: "list_projects", arguments: {} }, signal)
    expect(account).toEqual(MEMBER)
    return server.request("tools/call", { name: "create_work_item", arguments: { request: { projectKey: "KWB", title: "x" } } }, signal)
  })
  expect(result).toMatchObject({ ok: false, error: { code: "stale", reason: expect.stringContaining("The member switched the account on the Fuseki tab while this ran") } })
  expect(site.product.changed).toEqual([])
  expect(site.product.calls.flatMap(({ tool, account }) => tool === undefined ? [] : [[tool, account]])).toEqual([["list_projects", MEMBER.id]])
})

test("an answer that a switch overtook names the account it is from", async () => {
  const { use } = await connect()
  site.meanwhile = () => {
    site.meanwhile = undefined
    site.signIn(OTHER_MEMBER)
    return site.access.pass(signal)
  }
  const answer = await use("list_work_items", { projectKey: "KWB" })
  expect(used("list_work_items").map(({ account }) => account)).toEqual([MEMBER.id])
  expect(answer).toMatchObject({ structuredContent: { workbenchNotice: "The member switched to other@example.test while this ran. This answer is still from member@example.test.", records: ["First launch setup"] } })
})

test("a change whose answer got lost is reported as unknown and never sent again, and a read as a lost connection", async () => {
  await site.line.catalogue(signal)
  site.product.lost = "list_work_items"
  expect(await read()).toMatchObject({ error: { code: "offline" } })
  site.product.lost = "create_work_item"
  expect(await call("create_work_item", { projectKey: "KWB", title: "x" }))
    .toMatchObject({ error: { code: "uncertain", reason: "Fuseki didn't confirm the change. Read the record before trying again." } })
  expect(site.product.changed).toEqual(["x"])
  expect(saved).not.toHaveBeenCalled()
})

test("a site out of reach sends nothing and says so, also for a change", async () => {
  site.online = false
  expect(await call("create_work_item", { projectKey: "KWB", title: "x" }))
    .toMatchObject({ ok: false, error: { code: "stale", reason: "Fuseki didn't say who is signed in there. Nothing was sent. Try again." } })
  site.online = true
  expect(await read()).toMatchObject({ ok: true })
})

test("a refusal of the product stays apart from a missing sign-in", async () => {
  site.product.agent = "forbidden"
  expect(await read()).toMatchObject({ ok: false, error: { code: "denied", reason: "Access denied. Fuseki doesn't let this account use its tools." } })
  expect(failed).not.toHaveBeenCalled()
})

test("a confirmed change names its record from the product's own answer, and a refused one, a read or a delete names none", async () => {
  const address = "https://fuseki.dev/dashboard/items/KWB-1"
  // No agent uses a tool before it read the list.
  await site.line.catalogue(signal)
  await call("create_work_item", { projectKey: "KWB", title: "KWB-5 test", descriptionMarkdown: null })
  await call("add_comment", { referenceCode: "KWB-1", bodyMarkdown: "Said" })
  expect(saved.mock.calls.flat()).toEqual([
    { webUrl: address, title: "KWB-5 test", verb: "Created", fields: ["title"], project: "Workbench" },
    { webUrl: address, title: "KWB-1", verb: "Commented on", fields: [], project: "Workbench" },
  ])
  saved.mockClear()
  await call("create_work_item", { projectKey: "NONE", title: "x" })
  await read()
  await call("delete_work_item", { referenceCode: "KWB-1" })
  expect(saved).not.toHaveBeenCalled()
  expect(failed).not.toHaveBeenCalled()
})

test("every request that may change the product says so before it leaves, and no read does", async () => {
  // A tool that the list doesn't mark as a read counts as a change.
  await site.line.catalogue(signal)
  await read()
  expect(changing).not.toHaveBeenCalled()
  await call("create_work_item", { projectKey: "NONE", title: "x" })
  await call("close_sprint", { projectKey: "KWB" })
  expect(changing).toHaveBeenCalledTimes(2)
})

test("the project comes from the record's code or the field, and only from what the tool reads", async () => {
  await site.line.catalogue(signal)
  const about = (tool: string, request: object) => projectOf(site.line, tool, { request })
  expect(about("list_work_items", { projectKey: "KWB" })).toBe("KWB")
  expect(about("get_work_item", { referenceCode: "KWB-12" })).toBe("KWB")
  expect(about("get_work_item", { referenceCode: "not a code" })).toBeUndefined()
  // The product ignores both, so the answer may belong to any project.
  expect(about("get_insight", { recordId: "1", projectKey: "KWB", referenceCode: "KWB-1" })).toBeUndefined()
  expect(about("server_info", { projectKey: "KWB" })).toBeUndefined()
  expect(projectOf(site.line, "list_work_items", {})).toBeUndefined()
})

test("a Mentat tool that takes a project and doesn't keep to it names none", async () => {
  const mentat = await TestSite.create("mentat")
  await mentat.line.catalogue(signal)
  const request = { request: { projectId: "1", recordId: "2" } }
  expect(projectOf(mentat.line, "list_work_items", request)).toBe("1")
  // It reads any record's history.
  expect(projectOf(mentat.line, "get_history", request)).toBeUndefined()
  await mentat.dispose()
})

test("a channel of Benevox can stand beside a project of Fuseki", async () => {
  const benevox = await TestSite.create("benevox")
  const CHANNEL = "11111111-1111-4111-8111-111111111111"
  benevox.product.projects = [{ id: CHANNEL, name: "Builders", records: ["A video"] }]
  const compare = new Compare([new LineSource(site.line), new LineSource(benevox.line)], new AccountNews())
  expect(await compare.read([
    { product: "Fuseki", project: "Workbench", tool: "list_work_items", request: {} }, { product: "Benevox", project: "Builders", tool: "get_channel", request: {} },
    { product: "Fuseki", project: "Workbench", tool: "create_work_item", request: { title: "x" } },
  ], signal)).toEqual([
    { product: "Fuseki", project: "Workbench", outcome: "answered", answer: { records: ["First launch setup"] } },
    { product: "Benevox", project: "Builders", outcome: "answered", answer: { records: ["A video"] } },
    { product: "Fuseki", project: "Workbench", outcome: "failed", reason: "Fuseki has no read-only tool called create_work_item." },
  ])
  expect(site.product.changed).toEqual([])
  await benevox.dispose()
})
