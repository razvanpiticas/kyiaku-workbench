import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { ProductRoutines } from "../../apps/desktop/src/infrastructure/access/product-routines.ts"
import { TestSite } from "../fixtures/site.ts"

const NIGHTLY = { project: "Shop", name: "Nightly", schedule: "0 2 * * *", timeZone: "Europe/Bucharest", isEnabled: true }

let site: TestSite
beforeEach(async () => { site = await TestSite.create("mentat") })
afterEach(() => site.dispose())

function source() {
  const { routines } = site.product.product.reads
  if (!routines) throw new Error("No routines")
  const failed = vi.fn()
  const rows = new ProductRoutines(site.line, routines, { now: () => new Date("2026-12-19T10:00:00Z"), failed })
  return { failed, read: () => rows.read(new AbortController().signal) }
}

test("rows name product and project, and say when the routine is due in its own zone", async () => {
  const { failed, read } = source()
  site.product.routines = [NIGHTLY, { ...NIGHTLY, name: "Paused", isEnabled: false }, { ...NIGHTLY, name: "Unreadable", schedule: "@daily" }]
  expect(await read()).toEqual({ ok: true, value: [
    { id: expect.stringMatching(/^mentat\//), label: "Mentat · Shop · Nightly", selected: false, nextUtc: "2026-12-20T00:00:00.000Z" },
    { id: expect.stringMatching(/^mentat\//), label: "Mentat · Shop · Paused", selected: false },
    { id: expect.stringMatching(/^mentat\//), label: "Mentat · Shop · Unreadable", selected: false },
  ] })
  expect(failed).toHaveBeenCalledOnce()
})

test("nobody signed in, a refusal, a lost connection and a broken answer each say what they are", async () => {
  const { read } = source()
  site.signIn(undefined)
  expect(await read()).toEqual({ ok: false, error: { code: "invalid", reason: "Sign in to Mentat to see its routines.", recovery: "signIn" } })
  expect(site.product.calls.filter(({ tool }) => tool)).toEqual([])
  site.signIn(site.product.account)
  site.product.agent = "noOrganisation"
  expect(await read()).toMatchObject({ ok: false, error: { code: "denied", reason: "Access denied. Mentat doesn't let this account use its tools.", recovery: "review" } })
  site.product.agent = "ready"
  site.online = false
  expect(await read()).toMatchObject({ ok: false, error: { code: "offline", recovery: "retry" } })
  site.online = true
  expect(site.failed).not.toHaveBeenCalled()
  site.product.brokenTool = "list_portfolios"
  expect(await read()).toMatchObject({ ok: false, error: { code: "uncertain", reason: "Mentat couldn't be asked.", recovery: "retry" } })
  expect(site.failed).toHaveBeenCalledOnce()
})
