import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Profile } from "@workbench/contracts"
import { requestGrant } from "@workbench/products"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { GrantStore } from "../../apps/desktop/src/infrastructure/access/grant-store.ts"
import { GrantedDeletions } from "../../apps/desktop/src/infrastructure/access/granted-deletions.ts"
import { GrantedSource } from "../../apps/desktop/src/infrastructure/access/granted-source.ts"
import { LiveGrants } from "../../apps/desktop/src/infrastructure/access/live-grants.ts"
import { SentDeletes } from "../../apps/desktop/src/infrastructure/access/sent-deletes.ts"
import { MEMBER_ID, ProductRealm } from "../fixtures/product-realm.ts"
import { lockedVault, openVault } from "../fixtures/vault.ts"

const profile: Profile = { agent: "codex", profileId: "default" }
const TARGET = { project: "KWB", record: "KWB-7" }
const TITLE = "KWB-5 test Solo developers"
const NOW = new Date("2026-12-19T10:00:00.000Z")
const failed = vi.fn()
let folder: string
let file: string
let realm: ProductRealm
let store: GrantStore
let grants: LiveGrants

beforeEach(async () => {
  failed.mockReset()
  folder = await mkdtemp(join(tmpdir(), "workbench-sent-"))
  file = join(folder, "sent-deletes.json")
  realm = new ProductRealm("fuseki")
  realm.records.all.push({ id: "KWB-7", project: "KWB", code: "KWB-7", title: TITLE, revision: 12, changedAtUtc: "2026-12-19T10:00:00+00:00" })
  store = new GrantStore(join(folder, "access"), openVault, failed)
  grants = new LiveGrants(store)
  await connect()
})
afterEach(() => rm(folder, { recursive: true, force: true }))

function product() {
  const { agentAccess } = realm.product
  if (!agentAccess) throw new Error("No access")
  return { ...realm.product, agentAccess }
}

async function connect(): Promise<void> {
  const { agentAccess } = product()
  const request = await requestGrant(agentAccess, { again: false, fetch: realm.fetch })
  const live = await request.finish(new URLSearchParams({ code: "code", state: request.state, iss: agentAccess.issuer }))
  if (!live) throw new Error("No grant")
  await grants.keep({ profile, product: "fuseki" }, live.grant)
}

const load = (now = NOW) => SentDeletes.load(file, now, failed)
function deletions(sent: SentDeletes): GrantedDeletions {
  const source = new GrantedSource({
    product: product(), profile, grants, fetch: realm.fetch, version: "1", used: () => undefined, failed,
    remove: () => Promise.reject(new Error("unused")),
  })
  return new GrantedDeletions({ product: product(), profile, source, sent, now: () => NOW, unclosed: failed })
}
async function reviewed(source: GrantedDeletions) {
  const review = await source.review(TARGET, new AbortController().signal)
  if (!review.ok) throw new Error(review.error.reason)
  return review.value
}
const sentToProduct = () => realm.calls.filter(({ tool }) => tool === "delete_work_item").length

test.each([["lost", true], ["dropped", false]] as const)("a delete whose connection was %s can be looked up after Workbench closed, without its title and without a second delete", async (fault, deleted) => {
  const sent = await load()
  const source = deletions(sent)
  const review = await reviewed(source)
  realm[fault] = "delete_work_item"
  const committed = await source.commit(review, "approval-1")
  const key = realm.records.keys[0]?.id ?? ""
  expect(committed).toEqual({ outcome: "uncertain", key })
  const text = await readFile(file, "utf8")
  expect(text).not.toContain("Solo")
  expect(JSON.parse(text)).toEqual([{
    product: "fuseki", profile, account: MEMBER_ID, ...TARGET, code: "KWB-7", key, sentAtUtc: NOW.toISOString(),
  }])

  // Workbench starts again and knows nothing but the file.
  const later = await load()
  expect(later.all).toMatchObject([{ key, record: "KWB-7" }])
  expect(await deletions(later).conclude(review, key)).toEqual({ outcome: deleted ? "deleted" : "kept" })
  expect(sentToProduct()).toBe(1)
  expect(realm.records.keys).toMatchObject([{ id: key, outcome: deleted ? "Completed" : "Failed" }])
  expect((await load()).all).toEqual([])
})

test("a delete whose outcome is known leaves nothing behind", async () => {
  const sent = await load()
  const source = deletions(sent)
  realm.records.refusal = { code: "CONFLICT", message: "Something holds it up." }
  expect(await source.commit(await reviewed(source), "approval-1")).toEqual({ outcome: "failed", reason: "Something holds it up." })
  realm.records.refusal = undefined
  expect(await source.commit(await reviewed(source), "approval-2")).toEqual({ outcome: "deleted" })
  expect(sent.all).toEqual([])
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([])
})

test("a delete that ends while Workbench closes is looked up at the next start, because nobody saw how it ended", async () => {
  const sent = await load()
  const source = deletions(sent)
  const review = await reviewed(source)
  sent.leave()
  expect(await source.commit(review, "approval-1")).toEqual({ outcome: "deleted" })
  const later = await load()
  const key = later.all[0]?.key ?? ""
  // The key was closed already, and it still says what was written under it.
  expect(await deletions(later).conclude(review, key)).toEqual({ outcome: "deleted" })
  expect(sentToProduct()).toBe(1)
  expect((await load()).all).toEqual([])
})

test("nothing is deleted when its key can't be kept", async () => {
  const sent = await load()
  const source = deletions(sent)
  const review = await reviewed(source)
  await mkdir(file)
  expect(await source.commit(review, "approval-1")).toMatchObject({ outcome: "failed", reason: expect.stringContaining("wasn’t sent") })
  expect(sentToProduct()).toBe(0)
  expect(realm.records.all).toHaveLength(1)
  expect(realm.records.keys).toMatchObject([{ outcome: "Failed" }])
  expect(sent.all).toEqual([])
})

test("another account answers nothing about a delete, the cause is named and the note of it stays", async () => {
  const sent = await load()
  const source = deletions(sent)
  const review = await reviewed(source)
  realm.lost = "delete_work_item"
  await source.commit(review, "approval-1")
  realm.account = "0a5d1c1e-8a0e-4b52-9d53-6f0f4a0c7b11"
  await connect()
  const key = sent.all[0]?.key ?? ""
  expect(await source.conclude(review, key)).toEqual({ outcome: "hidden", reason: "Codex’s access to Fuseki now belongs to another account, which can’t see what happened." })
  expect((await load()).all).toHaveLength(1)

  // After a restart only the product can say whether the access still counts.
  realm.agent = "ended"
  grants = new LiveGrants(store)
  expect(await deletions(sent).conclude(review, key)).toEqual({ outcome: "hidden", reason: "Codex has no access to Fuseki any more. Connect it in Settings, then check again." })
  expect((await load()).all).toHaveLength(1)
})

test("a locked keyring is named as the cause, not the product or the access, and the note stays", async () => {
  const sent = await load()
  const source = deletions(sent)
  const review = await reviewed(source)
  realm.lost = "delete_work_item"
  await source.commit(review, "approval-1")
  const key = sent.all[0]?.key ?? ""
  grants = new LiveGrants(new GrantStore(join(folder, "access"), lockedVault, failed))
  const reason = "The keyring of this computer is locked or doesn't answer, so the agent's access can't be read. Unlock it, then start Workbench again."
  expect(await deletions(sent).conclude(review, key)).toEqual({ outcome: "hidden", reason })
  expect((await load()).all).toHaveLength(1)
  // Nothing new is asked either.
  expect(await deletions(sent).review(TARGET, new AbortController().signal)).toMatchObject({ ok: false, error: { reason } })

  grants = new LiveGrants(store)
  expect(await deletions(sent).conclude(review, key)).toEqual({ outcome: "deleted" })
  expect((await load()).all).toEqual([])
})

test("a note that is a week old, or a damaged file, is let go", async () => {
  const sent = await load()
  await sent.add({ product: "fuseki", profile, account: MEMBER_ID, ...TARGET, code: "KWB-7", key: "one", sentAtUtc: NOW.toISOString() })
  expect((await load(new Date("2026-12-26T09:00:00Z"))).all).toHaveLength(1)
  expect((await load(new Date("2026-12-26T11:00:00Z"))).all).toEqual([])
  expect(failed).not.toHaveBeenCalled()
  await writeFile(file, "{ damaged")
  expect((await load()).all).toEqual([])
  expect(failed).toHaveBeenCalledOnce()
})
