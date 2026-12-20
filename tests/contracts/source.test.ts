import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Profile, Result } from "@workbench/contracts"
import { requestGrant, type DeletionTarget, type ToolAnswer } from "@workbench/products"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { Compare } from "../../apps/desktop/src/application/compare.ts"
import { GrantStore } from "../../apps/desktop/src/infrastructure/access/grant-store.ts"
import { GrantedSource } from "../../apps/desktop/src/infrastructure/access/granted-source.ts"
import { LiveGrants } from "../../apps/desktop/src/infrastructure/access/live-grants.ts"
import { MEMBER_ID, ProductRealm } from "../fixtures/product-realm.ts"
import { lockedVault, openVault } from "../fixtures/vault.ts"

const profile: Profile = { agent: "codex", profileId: "default" }
const pair = { profile, product: "fuseki" }
const signal = new AbortController().signal
let folder: string
let realm: ProductRealm
let grants: LiveGrants
let source: GrantedSource
const used = vi.fn<(account: string) => void>()
const failed = vi.fn()
const remove = vi.fn<(target: DeletionTarget) => Promise<Result<ToolAnswer>>>()

beforeEach(async () => {
  used.mockReset()
  failed.mockReset()
  remove.mockReset()
  folder = await mkdtemp(join(tmpdir(), "workbench-source-"))
  realm = new ProductRealm("fuseki")
  realm.projects = [{ id: "KWB", name: "Workbench", records: ["First launch setup"] }]
  grants = new LiveGrants(new GrantStore(folder, openVault, failed))
  source = new GrantedSource({ product: product(), profile, grants, fetch: realm.fetch, version: "1", used, failed, remove })
})
afterEach(() => rm(folder, { recursive: true, force: true }))

function access() {
  if (!realm.product.agentAccess) throw new Error("No access")
  return realm.product.agentAccess
}

function product() {
  return { ...realm.product, agentAccess: access() }
}

async function connect(): Promise<void> {
  const request = await requestGrant(access(), { again: false, fetch: realm.fetch })
  const live = await request.finish(new URLSearchParams({ code: "code", state: request.state, iss: access().issuer }))
  if (!live) throw new Error("No grant")
  await grants.keep(pair, live.grant)
}
const tokens = () => realm.calls.filter(({ url }) => url.endsWith("/token")).length
const read = () => source.call("list_work_items", { request: { projectKey: "KWB" } }, signal)

test("without this agent's own grant the product isn't even asked", async () => {
  expect(await read()).toMatchObject({ ok: false, error: { code: "invalid", recovery: "connect" } })
  const reason = "The member hasn't connected Codex to Fuseki, or that access ended. Only the member can connect it, in Workbench under Settings, Products for Codex."
  // Nobody refused anything, so the agent hears what is missing and where the member changes that.
  const compare = new Compare([source], vi.fn())
  expect(await compare.list({}, signal)).toEqual([{ product: "Fuseki", outcome: "notConnected", reason }])
  expect(await compare.call("fuseki_list_work_items", { request: { projectKey: "KWB" } }, signal)).toEqual({ product: "Fuseki", project: "KWB", outcome: "notConnected", reason })
  expect(realm.calls).toEqual([])
  expect(used).not.toHaveBeenCalled()
})

test("access behind a locked keyring isn't called denied, and works again once the keyring is open", async () => {
  await connect()
  const started = (vault: typeof openVault) => {
    grants = new LiveGrants(new GrantStore(folder, vault, failed))
    source = new GrantedSource({ product: product(), profile, grants, fetch: realm.fetch, version: "1", used, failed, remove })
  }
  started(lockedVault)
  const before = realm.calls.length
  const reason = "The keyring of this computer is locked or doesn't answer, so the agent's access can't be read. Unlock it, then start Workbench again."
  const compare = new Compare([source], vi.fn())
  expect(await compare.list({}, signal)).toEqual([{ product: "Fuseki", outcome: "failed", reason }])
  expect(await compare.call("fuseki_create_work_item", { request: { projectKey: "KWB", title: "x" } }, signal)).toEqual({ product: "Fuseki", project: "KWB", outcome: "failed", reason })
  expect(realm.calls).toHaveLength(before)
  started(openVault)
  expect(await read()).toMatchObject({ ok: true })
})

test("one token serves many calls, and a new connection never uses the old one", async () => {
  await connect()
  const before = tokens()
  for (let turn = 0; turn < 3; turn += 1) expect(await read()).toEqual({ ok: true, value: { refused: false, answer: { records: ["First launch setup"] } } })
  expect(tokens()).toBe(before + 1)
  const changed = vi.fn()
  const stop = grants.watch(changed)
  await connect()
  expect(changed).toHaveBeenCalledExactlyOnceWith(pair)
  await read()
  expect(tokens()).toBe(before + 3)
  stop()
  await connect()
  expect(changed).toHaveBeenCalledOnce()
})

test("an answer names the account it was given to, and a refusal names none", async () => {
  await connect()
  await read()
  expect(new Set(used.mock.calls.flat())).toEqual(new Set([MEMBER_ID]))
  used.mockClear()
  realm.agent = "forbidden"
  expect(await read()).toMatchObject({ error: { code: "denied" } })
  expect(used).not.toHaveBeenCalled()
})

test("a grant that ended is told like a missing one, and once", async () => {
  await connect()
  const changed = vi.fn()
  grants.watch(changed)
  realm.agent = "ended"
  expect(await read()).toMatchObject({ error: { code: "invalid", recovery: "connect" } })
  expect(await read()).toMatchObject({ error: { code: "invalid", recovery: "connect" } })
  expect(changed).toHaveBeenCalledOnce()
})

test("a renewal that nobody waits for any more is still kept, and Workbench can wait for it", async () => {
  await connect()
  const held = Promise.withResolvers<undefined>()
  const asked = Promise.withResolvers<undefined>()
  // The product has made the old grant worthless by the time its answer is on the way.
  const slow: typeof realm.fetch = async (url, init) => {
    const response = await realm.fetch(url, init)
    if (!String(url).endsWith("/token")) return response
    asked.resolve(undefined)
    await Promise.race([held.promise, new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))])
    return response
  }
  const leaving = new AbortController()
  const ending = new GrantedSource({ product: product(), profile, grants, fetch: slow, version: "1", used, failed, remove })
  const lost = ending.projects(leaving.signal)
  await asked.promise
  leaving.abort()
  expect(await lost).toMatchObject({ ok: false })
  let kept = false
  const settled = grants.settled().then(() => { kept = true })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(kept).toBe(false)
  held.resolve(undefined)
  await settled
  expect(await read()).toMatchObject({ ok: true })
  // A start of Workbench knows no more than what was saved.
  grants = new LiveGrants(new GrantStore(folder, openVault, failed))
  source = new GrantedSource({ product: product(), profile, grants, fetch: realm.fetch, version: "1", used, failed, remove })
  expect(await read()).toMatchObject({ ok: true })
})

test("a tool that isn't on the list is refused by name, with who has to do it instead", async () => {
  await connect()
  for (const name of ["update_project", "start_change_set", "revert_change_set", "close_sprint", "purge", "get_access_token"]) {
    expect(await source.call(name, { request: { projectKey: "KWB" } }, signal))
      .toMatchObject({ error: { code: "unsupported", reason: `An agent can't use ${name} of Fuseki here. The member has to do that in Fuseki.` } })
  }
  expect(realm.calls.flatMap(({ tool }) => tool ?? [])).toEqual([])
})

test("a delete is never sent. It goes to the member with exactly its own target", async () => {
  await connect()
  remove.mockResolvedValue({ ok: true, value: { refused: true, answer: "declined" } })
  const ask = (request: object) => source.call("delete_work_item", request as Record<string, unknown>, signal)
  expect(await ask({ request: { referenceCode: "KWB-5" } })).toEqual({ ok: true, value: { refused: true, answer: "declined" } })
  expect(remove).toHaveBeenCalledExactlyOnceWith({ project: "KWB", record: "KWB-5" }, signal)
  // Nothing that only looks like the request is cut down to it.
  for (const wrong of [{}, { referenceCode: "KWB-5" }, { request: { referenceCode: "KWB-5/../KWB-6" } }, { request: { referenceCode: "KWB-5", changeSetId: "1" } }, { request: { referenceCode: "KWB-5" }, approved: true }]) {
    expect(await ask(wrong)).toMatchObject({ ok: false, error: { code: "invalid" } })
  }
  expect(remove).toHaveBeenCalledOnce()
  expect(realm.calls.flatMap(({ tool }) => tool ?? [])).toEqual([])
  // An account that may not delete has no such tool.
  realm.mayDelete = false
  source.forget()
  expect(await ask({ request: { referenceCode: "KWB-5" } })).toMatchObject({ error: { code: "unsupported" } })
})

test("a change whose answer got lost is reported as unknown, and a read as a lost connection", async () => {
  await connect()
  await source.tools(signal)
  realm.lost = "list_work_items"
  expect(await read()).toMatchObject({ error: { code: "offline" } })
  realm.lost = "create_work_item"
  expect(await source.call("create_work_item", { request: { projectKey: "KWB", title: "x" } }, signal))
    .toMatchObject({ error: { code: "uncertain", reason: "Fuseki didn't confirm the change. Read the record before trying again." } })
  // It was sent once and never again.
  expect(realm.changed).toEqual(["x"])
})

test("the project comes from the record's code or the field, and only from what the tool reads", async () => {
  expect(source.projectOf("list_work_items", { request: { projectKey: "KWB" } })).toBe("KWB")
  await connect()
  await source.tools(signal)
  expect(source.projectOf("list_work_items", { request: { projectKey: "KWB" } })).toBe("KWB")
  expect(source.projectOf("get_work_item", { request: { referenceCode: "KWB-12" } })).toBe("KWB")
  expect(source.projectOf("get_work_item", { request: { referenceCode: "not a code" } })).toBeUndefined()
  // The product ignores both, so the answer may belong to any project.
  expect(source.projectOf("get_insight", { request: { recordId: "1", projectKey: "KWB", referenceCode: "KWB-1" } })).toBeUndefined()
  expect(source.projectOf("server_info", { request: { projectKey: "KWB" } })).toBeUndefined()
  expect(source.projectOf("list_work_items", {})).toBeUndefined()
})

test("a Mentat tool that takes a project and doesn't keep to it names none", async () => {
  realm = new ProductRealm("mentat")
  const mentat = new GrantedSource({ product: product(), profile, grants, fetch: realm.fetch, version: "1", used, failed, remove })
  const request = { request: { projectId: "1", recordId: "2", runId: "3", documentId: "4" } }
  expect(mentat.projectOf("list_work_items", request)).toBe("1")
  // It reads any record's history.
  expect(mentat.projectOf("get_history", request)).toBeUndefined()
})

test("the project is put only where a tool takes it", () => {
  const tool = (fields: string[]) => ({ name: "t", description: "", reads: true, inputSchema: { properties: { request: { properties: Object.fromEntries(fields.map(field => [field, {}])) } } } })
  const project = { id: "KWB", name: "Workbench" }
  expect(source.argumentsFor(tool(["projectKey"]), project, { query: "x" })).toEqual({ request: { projectKey: "KWB", query: "x" } })
  expect(source.argumentsFor(tool(["referenceCode"]), project, { referenceCode: "KWB-1" })).toEqual({ request: { referenceCode: "KWB-1" } })
  expect(source.argumentsFor({ ...tool([]), inputSchema: { type: "object" } }, project, {})).toEqual({})
})

test("a confirmed change names its record from the product's own answer, and a refused one or a read names none", async () => {
  await connect()
  const change = (tool: string, request: object) => source.call(tool, { request }, signal)
  const saved = { webUrl: "https://fuseki.dev/dashboard/items/KWB-1", title: "KWB-5 test" }
  expect(await change("create_work_item", { projectKey: "KWB", title: "KWB-5 test", descriptionMarkdown: null }))
    .toMatchObject({ ok: true, value: { saved: { ...saved, verb: "Created", fields: ["title"] } } })
  expect(await change("add_comment", { referenceCode: "KWB-1", bodyMarkdown: "Said" }))
    .toMatchObject({ ok: true, value: { saved: { webUrl: saved.webUrl, title: "KWB-1", verb: "Commented on", fields: [] } } })
  const refused = await change("create_work_item", { projectKey: "NONE", title: "x" })
  expect(refused).toMatchObject({ ok: true, value: { refused: true } })
  expect(refused).not.toHaveProperty("value.saved")
  expect(await read()).not.toHaveProperty("value.saved")
  expect(failed).not.toHaveBeenCalled()
})
