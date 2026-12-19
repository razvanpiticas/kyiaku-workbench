import { commitDeletion, concludeDeletion, PRODUCTS, reviewDeletion, type DeletionTarget } from "@workbench/products"
import { beforeEach, describe, expect, test, vi } from "vitest"

import { ProductRealm } from "../fixtures/product-realm.ts"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const ENTRY = "22222222-2222-4222-8222-222222222222"
const RECORD = { title: "KWB-5 test Agencies", revision: 12, changedAtUtc: "2026-12-19T10:00:00.12+00:00" }

/** The same promises for both products: what each needs to delete one record, and the tools it uses for that. */
const CASES = [
  { id: "mentat", target: { project: PROJECT, record: ENTRY }, code: "CS-02", remove: "delete_entry", begin: "start_run", end: "end_run" },
  { id: "fuseki", target: { project: "KWB", record: "KWB-7" }, code: "KWB-7", remove: "delete_work_item", begin: "start_change_set", end: "complete_change_set" },
] as const

describe.each(CASES)("$id", ({ id, target, code, remove, begin, end }) => {
  let realm: ProductRealm
  const unclosed = vi.fn()
  const sending = vi.fn<(key: string) => Promise<void>>()

  beforeEach(() => {
    vi.resetAllMocks()
    sending.mockResolvedValue()
    realm = new ProductRealm(id)
    realm.records.all.push({ id: target.record, project: target.project, code, ...RECORD }, { id: "other", project: target.project, code: "X-1", ...RECORD })
  })

  const product = () => {
    const { agentAccess, agentActions } = realm.product
    if (!agentAccess) throw new Error("No access")
    return { agentAccess, agentActions }
  }
  const options = () => ({ accessToken: "token", version: "1", fetch: realm.fetch, signal: AbortSignal.timeout(10_000) })
  const review = (about: DeletionTarget = target) => reviewDeletion(product(), about, options())
  const approved = async () => {
    const record = await review()
    if (typeof record === "string") throw new Error(record)
    return record
  }
  const commit = async (name = "approval-1", record?: Awaited<ReturnType<typeof approved>>) =>
    commitDeletion(product(), target, record ?? await approved(), { ...options(), name, sending, unclosed })
  const used = (tool: string) => realm.calls.filter(call => call.tool === tool).length
  const left = () => realm.records.all.map(record => record.code)

  test("the member sees the record as it is now, and reading it changes nothing", async () => {
    expect(await review()).toEqual({
      title: RECORD.title, code, revision: "12", changedAtUtc: RECORD.changedAtUtc, ...(id === "mentat" && { counted: 12 }),
    })
    expect(realm.records.keys).toEqual([])
  })

  test("an account without the right to delete, or without any access, is told apart from a missing record", async () => {
    realm.mayDelete = false
    expect(await review()).toBe("unavailable")
    realm.mayDelete = true
    expect(await review({ ...target, record: id === "mentat" ? PROJECT : "KWB-99" })).toBe("missing")
    realm.agent = "noOrganisation"
    expect(await review()).toBe("denied")
  })

  test("an approved delete runs once under a key of its own, which is closed afterwards", async () => {
    expect(await commit()).toEqual({ outcome: "deleted" })
    expect(left()).toEqual(["X-1"])
    expect(realm.records.keys).toMatchObject([{ outcome: "Completed", deleted: [target.record] }])
    expect(sending.mock.calls).toEqual([[realm.records.keys[0]?.id]])
    expect([used(begin), used(remove), used(end)]).toEqual([1, 1, 1])
    expect(unclosed).not.toHaveBeenCalled()
  })

  test.each([
    ["the record changed", () => { for (const record of realm.records.all) record.revision += 1 }],
    ["the title changed", () => { for (const record of realm.records.all) record.title = "Another" }],
    ["the record is gone", () => { realm.records.all.shift() }],
    ["the right to delete is gone", () => { realm.mayDelete = false }],
    ["the access is gone", () => { realm.agent = "forbidden" }],
  ])("nothing is sent when %s after the approval", async (_what, change) => {
    const record = await approved()
    change()
    expect(await commit("approval-1", record)).toEqual({ outcome: "changed" })
    expect([used(begin), used(remove)]).toEqual([0, 0])
    expect(sending).not.toHaveBeenCalled()
  })

  test("a change that comes while the key is opened is still seen", async () => {
    const record = await approved()
    realm.records.before = { tool: begin, act: () => { for (const one of realm.records.all) one.revision += 1 } }
    expect(await commit("approval-1", record)).toEqual({ outcome: "changed" })
    expect(used(remove)).toBe(0)
    expect(realm.records.keys).toMatchObject([{ outcome: "Failed", deleted: [] }])
  })

  test("the product's own refusal comes back in its words", async () => {
    realm.records.refusal = { code: "CONFLICT", message: `${code} cannot be removed: something holds it up.` }
    expect(await commit()).toEqual({ outcome: "refused", reason: `${code} cannot be removed: something holds it up.` })
    expect(left()).toContain(code)
    expect(realm.records.keys).toMatchObject([{ outcome: "Failed" }])
  })

  test.each([["lost", true], ["dropped", false]] as const)("a delete whose connection was %s is found out by its key, never sent again", async (fault, deleted) => {
    const record = await approved()
    realm[fault] = remove
    await expect(commit("approval-1", record)).rejects.toThrow()
    const [[key = ""] = []] = sending.mock.calls
    expect(used(end)).toBe(0)
    expect(await concludeDeletion(product(), target, key, options())).toBe(deleted)
    expect(left().includes(code)).toBe(!deleted)
    expect(realm.records.keys).toMatchObject([{ id: key, outcome: deleted ? "Completed" : "Failed" }])
    // Asking again says the same, although the key is closed by now.
    expect(await concludeDeletion(product(), target, key, options())).toBe(deleted)
    expect(used(remove)).toBe(1)
  })

  test("an answer that nobody knows the meaning of counts as lost", async () => {
    realm.records.refusal = { code: "UPSTREAM_UNAVAILABLE", message: "Try later" }
    await expect(commit()).rejects.toThrow("UPSTREAM_UNAVAILABLE")
    expect(sending).toHaveBeenCalledOnce()
  })

  test("a key that can't be closed takes nothing from a confirmed delete", async () => {
    realm.brokenTool = end
    expect(await commit()).toEqual({ outcome: "deleted" })
    expect(unclosed).toHaveBeenCalledOnce()
  })

  test("nothing is sent before its key is kept", async () => {
    const record = await approved()
    sending.mockImplementation(() => {
      expect(used(remove)).toBe(0)
      return Promise.reject(new Error("disk full"))
    })
    await expect(commit("approval-1", record)).rejects.toThrow("disk full")
    expect(used(remove)).toBe(0)
    expect(realm.records.keys).toMatchObject([{ outcome: "Failed" }])
  })

  test("a failure before the delete left is no uncertain delete", async () => {
    realm.brokenTool = begin
    await expect(commit()).rejects.toThrow()
    expect(sending).not.toHaveBeenCalled()
    expect(left()).toContain(code)
  })
})

test("Mentat refuses a canvas that moved right before the delete, and that is a stale approval", async () => {
  const realm = new ProductRealm("mentat")
  const [{ target }] = CASES
  realm.records.all.push({ id: ENTRY, project: PROJECT, code: "CS-02", ...RECORD })
  const { agentAccess, agentActions } = realm.product
  if (!agentAccess) throw new Error("No access")
  const options = { accessToken: "token", version: "1", fetch: realm.fetch, signal: AbortSignal.timeout(10_000) }
  const record = await reviewDeletion({ agentAccess, agentActions }, target, options)
  if (typeof record === "string") throw new Error(record)
  realm.records.before = { tool: "delete_entry", act: () => { for (const one of realm.records.all) one.revision += 1 } }
  expect(await commitDeletion({ agentAccess, agentActions }, target, record, { ...options, name: "a", sending: () => Promise.resolve(), unclosed: () => undefined })).toEqual({ outcome: "changed" })
  expect(realm.records.all).toHaveLength(1)
})

test("the member reads everything that Mentat deletes with an entry", () => {
  const { consequence = "", description = "" } = PRODUCTS.find(({ id }) => id === "mentat")?.agentActions.deletion ?? {}
  for (const lost of ["hypotheses", "experiments", "contradictions", "risks", "connections", "files"]) {
    expect(consequence).toContain(lost)
    expect(description).toContain(lost)
  }
  // What matters most stands first, where it is always in view.
  expect(consequence).toMatch(/^This can’t be undone\./)
})

test("Benevox has no delete for agents", () => {
  expect(PRODUCTS.find(({ id }) => id === "benevox")?.agentActions.deletion).toBeUndefined()
})
