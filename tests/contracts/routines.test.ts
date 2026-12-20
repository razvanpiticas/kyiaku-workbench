import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FIRST_PROFILE, type Profile } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { GrantStore } from "../../apps/desktop/src/infrastructure/access/grant-store.ts"
import { Link } from "../../apps/desktop/src/infrastructure/access/link.ts"
import { LiveGrants } from "../../apps/desktop/src/infrastructure/access/live-grants.ts"
import { ProductRoutines } from "../../apps/desktop/src/infrastructure/access/product-routines.ts"
import { ProductRealm } from "../fixtures/product-realm.ts"
import { lockedVault, openVault } from "../fixtures/vault.ts"

const codex: Profile = { agent: "codex", profileId: "default" }
const NIGHTLY = { project: "Shop", name: "Nightly", schedule: "0 2 * * *", timeZone: "Europe/Bucharest", isEnabled: true }

let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "routines-")) })
afterEach(() => rm(folder, { recursive: true, force: true }))

async function product() {
  const realm = new ProductRealm("mentat")
  const { id, label, agentAccess } = realm.product
  if (!agentAccess) throw new Error("No access")
  const store = new GrantStore(folder, openVault, vi.fn())
  const grants = new LiveGrants(store)
  const state = { profile: FIRST_PROFILE, online: true }
  const failed = vi.fn()
  const fetch: typeof realm.fetch = (url, init) => state.online ? realm.fetch(url, init) : Promise.reject(new TypeError("offline"))
  const source = new ProductRoutines({ id, label, agentAccess }, {
    grants, fetch, version: "1", profile: () => state.profile, now: () => new Date("2026-12-19T10:00:00Z"), failed,
  })
  // The fake's first token.
  await realm.answer("POST", `${agentAccess.issuer}/protocol/openid-connect/token`, "grant_type=authorization_code")
  await store.write(FIRST_PROFILE, id, { refreshToken: "refresh-1", account: "agent@example.test" })
  return { realm, agentAccess, store, grants, state, failed, fetch, read: () => source.read(new AbortController().signal) }
}

test("rows name product and project, and say when the routine is due in its own zone", async () => {
  const { realm, failed, read } = await product()
  realm.routines = [NIGHTLY, { ...NIGHTLY, name: "Paused", isEnabled: false }, { ...NIGHTLY, name: "Unreadable", schedule: "@daily" }]
  expect(await read()).toEqual({ ok: true, value: [
    { id: expect.stringMatching(/^mentat\//), label: "Mentat · Shop · Nightly", selected: false, nextUtc: "2026-12-20T00:00:00.000Z" },
    { id: expect.stringMatching(/^mentat\//), label: "Mentat · Shop · Paused", selected: false },
    { id: expect.stringMatching(/^mentat\//), label: "Mentat · Shop · Unreadable", selected: false },
  ] })
  expect(failed).toHaveBeenCalledOnce()
})

test("no access, a refusal, a lost connection and a broken answer each say what they are", async () => {
  const { realm, state, failed, read } = await product()
  state.profile = codex
  expect(await read()).toEqual({ ok: false, error: { code: "invalid", reason: "Connect Codex to Mentat in Settings to see its routines.", recovery: "connect" } })
  expect(realm.calls.filter(({ tool }) => tool)).toEqual([])
  state.profile = FIRST_PROFILE
  realm.agent = "noOrganisation"
  expect(await read()).toMatchObject({ ok: false, error: { code: "denied", reason: "Mentat doesn't let agent@example.test use its tools through an agent.", recovery: "connect" } })
  realm.agent = "ready"
  state.online = false
  expect(await read()).toMatchObject({ ok: false, error: { code: "offline", recovery: "retry" } })
  state.online = true
  expect(failed).not.toHaveBeenCalled()
  realm.brokenTool = "list_portfolios"
  expect(await read()).toMatchObject({ ok: false, error: { code: "uncertain", reason: "The routines of Mentat couldn't be read.", recovery: "retry" } })
  expect(failed).toHaveBeenCalledOnce()
})

test("a locked keyring is named as the cause, and Connect isn't offered for an access that is there", async () => {
  const { agentAccess, state, failed, fetch, realm } = await product()
  const { id, label } = realm.product
  const source = new ProductRoutines({ id, label, agentAccess }, {
    grants: new LiveGrants(new GrantStore(folder, lockedVault, vi.fn())), fetch, version: "1", profile: () => state.profile, now: () => new Date(), failed,
  })
  expect(await source.read(new AbortController().signal)).toEqual({ ok: false, error: {
    code: "unsupported", recovery: "retry",
    reason: "The keyring of this computer is locked or doesn't answer, so the agent's access can't be read. Unlock it, then start Workbench again.",
  } })
  expect(failed).not.toHaveBeenCalled()
})

test("two uses at once never renew the same grant twice, so neither loses the access", async () => {
  const { realm, agentAccess, store, grants, fetch, read } = await product()
  const renew = () => grants.renew({ profile: FIRST_PROFILE, product: "mentat" }, agentAccess, new Link(fetch, new AbortController().signal))
  const [list, renewed, again] = await Promise.all([read(), renew(), renew()])
  expect(list).toMatchObject({ ok: true })
  expect([renewed, again].map(live => live?.grant.refreshToken)).toEqual(["refresh-3", "refresh-4"])
  expect(await store.read(FIRST_PROFILE, "mentat")).toMatchObject({ refreshToken: "refresh-4" })
  realm.agent = "ended"
  expect(await renew()).toBeUndefined()
  expect(await store.read(FIRST_PROFILE, "mentat")).toBeUndefined()
})

test("waiting for another use can be cancelled", async () => {
  const { agentAccess, grants, fetch } = await product()
  const release = Promise.withResolvers<undefined>()
  const slow: typeof fetch = async (url, init) => {
    await release.promise
    return fetch(url, init)
  }
  const pair = { profile: FIRST_PROFILE, product: "mentat" }
  const first = grants.renew(pair, agentAccess, new Link(slow, new AbortController().signal))
  const cancelled = new AbortController()
  const second = grants.renew(pair, agentAccess, new Link(fetch, cancelled.signal))
  const third = grants.renew(pair, agentAccess, new Link(fetch, new AbortController().signal))
  cancelled.abort(new Error("cancelled"))
  await expect(second).rejects.toThrow("cancelled")
  release.resolve(undefined)
  expect((await first)?.grant.refreshToken).toBe("refresh-2")
  expect((await third)?.grant.refreshToken).toBe("refresh-3")
})
