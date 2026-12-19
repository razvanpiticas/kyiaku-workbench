import type { Result, Site } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { RealmAccess, type Memberships, type SiteViews, type Standing, type ViewChange } from "./realm-access.ts"

const PRODUCTS = [{ id: "mentat", label: "Mentat" }, { id: "fuseki", label: "Fuseki" }]

function realms(standings: Partial<Record<string, Standing | Error>> = {}) {
  const listeners = new Map<string, (change: ViewChange) => void>()
  const held = new Map<string, (held: boolean) => void>()
  const shown: (string | undefined)[] = []
  const views = {
    open: vi.fn<SiteViews["open"]>((product, onChange, onHeld) => {
      listeners.set(product, onChange)
      held.set(product, onHeld)
    }),
    close: vi.fn<SiteViews["close"]>(),
    forget: vi.fn<SiteViews["forget"]>(() => Promise.resolve()),
    reload: vi.fn<SiteViews["reload"]>(),
    home: vi.fn<SiteViews["home"]>(),
    visit: vi.fn<SiteViews["visit"]>(),
    show: vi.fn<SiteViews["show"]>(product => { shown.push(product) }),
    place: vi.fn<SiteViews["place"]>(),
  }
  const read = vi.fn<Memberships["read"]>(product => {
    const standing = standings[product] ?? "signedIn"
    return standing instanceof Error ? Promise.reject(standing) : Promise.resolve(standing)
  })
  const keep = vi.fn((_products: string[]): Promise<Result<unknown>> => Promise.resolve({ ok: true, value: undefined }))
  const listener = { publish: vi.fn(), left: vi.fn(), keep, failed: vi.fn() }
  const access = new RealmAccess({ products: PRODUCTS, views, memberships: { read }, listener })
  return {
    access, views, listener, read, standings,
    change: (product: string, change: ViewChange) => listeners.get(product)?.(change),
    hold: (product: string, isHeld: boolean) => held.get(product)?.(isHeld),
    shown: () => shown.at(-1),
    site: (product: string): Site | undefined => access.state.open.find(site => site.product === product),
  }
}

/** Lets every answered check take effect. */
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

test("no tab exists before the member chooses a product", () => {
  expect(realms().access.state).toEqual({ open: [], active: undefined })
})

test("signing in opens one view, and asking again only selects it", async () => {
  const { access, views, shown } = realms()
  await access.signIn("fuseki")
  await access.signIn("mentat")
  await access.signIn("fuseki")
  expect(views.open).toHaveBeenCalledTimes(2)
  expect(shown()).toBe("fuseki")
  expect(access.state).toEqual({
    open: [{ product: "mentat", access: "signIn", load: "loading" }, { product: "fuseki", access: "signIn", load: "loading" }],
    active: "fuseki",
  })
})

test("a product counts as connected, is shown and is kept only after it confirmed the member", async () => {
  const { access, listener, change, shown, site } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "signIn" })
  expect(site("mentat")).toMatchObject({ access: "signIn", load: "ready" })
  expect(listener.keep).not.toHaveBeenCalled()
  change("mentat", { load: "ready", landing: "content" })
  expect(site("mentat")).toMatchObject({ access: "checking", load: "ready" })
  expect(shown()).toBeUndefined()
  expect(listener.keep).not.toHaveBeenCalled()
  await settled()
  expect(site("mentat")).toMatchObject({ access: "member" })
  expect(shown()).toBe("mentat")
  change("mentat", { load: "ready", landing: "content" })
  expect(site("mentat")).toMatchObject({ access: "member" })
  await settled()
  expect(listener.keep).toHaveBeenCalledExactlyOnceWith(["mentat"])
})

test("a new account without an organisation reads the product's own page", async () => {
  const { access, views, listener, change, shown, site } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "noAccess" })
  expect(site("mentat")).toMatchObject({ access: "signIn" })
  expect(shown()).toBe("mentat")
  expect(views.close).not.toHaveBeenCalled()
  expect(listener.keep).not.toHaveBeenCalled()
})

test("a kept product is shown only after the product confirmed the member", async () => {
  const { access, views, change, shown, site } = realms()
  const restored = access.restore(["fuseki", "gone"])
  expect(access.state).toEqual({ open: [{ product: "fuseki", access: "checking", load: "loading" }], active: "fuseki" })
  expect(views.open).not.toHaveBeenCalled()
  await restored
  expect(views.open).toHaveBeenCalledOnce()
  expect(shown()).toBeUndefined()
  change("fuseki", { load: "ready", landing: "content" })
  await settled()
  expect(site("fuseki")).toMatchObject({ access: "member" })
  expect(shown()).toBe("fuseki")
})

test("each kept product gets its own answer", async () => {
  const { access, views, listener, site } = realms({ mentat: "signedOut", fuseki: "refused" })
  await access.restore(["mentat", "fuseki"])
  expect(site("mentat")).toEqual({ product: "mentat", access: "ended", load: "ready" })
  expect(site("fuseki")).toEqual({ product: "fuseki", access: "denied", load: "ready" })
  expect(views.open).not.toHaveBeenCalled()
  expect(listener.keep).toHaveBeenLastCalledWith(["mentat"])
  expect(access.state.active).toBe("mentat")
  expect(access.open("fuseki")).toMatchObject({ ok: false, error: { recovery: "signIn" } })
  await access.signIn("mentat")
  expect(site("mentat")).toMatchObject({ access: "signIn", load: "loading" })
})

test("a kept session that turns out to be over ends without showing a page", async () => {
  const { access, views, change, shown, site } = realms()
  await access.restore(["mentat"])
  change("mentat", { load: "ready", landing: "signIn" })
  expect(site("mentat")).toMatchObject({ access: "ended" })
  expect(views.close).toHaveBeenCalledWith("mentat")
  expect(shown()).toBeUndefined()
})

test("an unreachable product takes nothing away and can be tried again", async () => {
  const { access, listener, standings, views, site } = realms({ mentat: new Error("offline") })
  await access.restore(["mentat"])
  expect(site("mentat")).toEqual({ product: "mentat", access: "checking", load: "failed" })
  expect(listener.failed).toHaveBeenCalledExactlyOnceWith("mentat", "checking", new Error("offline"))
  expect(listener.keep).not.toHaveBeenCalled()
  standings["mentat"] = "signedIn"
  access.reload("mentat")
  await settled()
  expect(views.open).toHaveBeenCalledOnce()
})

test("revoked content disappears when the tab is opened again", async () => {
  const { access, standings, views, listener, change, shown, site } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  standings["mentat"] = "refused"
  access.open("mentat")
  await settled()
  expect(site("mentat")).toMatchObject({ access: "denied" })
  expect(views.forget).toHaveBeenCalledExactlyOnceWith("mentat")
  expect(shown()).toBeUndefined()
  expect(access.state.active).toBeUndefined()
  expect(listener.keep).toHaveBeenLastCalledWith([])
})

test("signing in after a refusal waits until the refused account's session is gone", async () => {
  const { access, standings, views, listener, change, site } = realms({ mentat: "refused" })
  let cleared = () => {}
  views.forget.mockImplementation(() => new Promise(resolve => { cleared = resolve }))
  await access.restore(["mentat"])
  expect(site("mentat")).toMatchObject({ access: "denied" })
  const signingIn = access.signIn("mentat")
  await settled()
  expect(views.open).not.toHaveBeenCalled()
  cleared()
  await signingIn
  expect(views.open).toHaveBeenCalledOnce()

  // A session that couldn't be cleared opens the site again. The product's own answer still comes first.
  views.forget.mockRejectedValue(new Error("busy"))
  listener.publish.mockClear()
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "denied" })
  expect(listener.publish.mock.calls.flatMap(([{ open }]) => open.map(({ access }: Site) => access))).not.toContain("member")
  expect(listener.failed).toHaveBeenCalledExactlyOnceWith("mentat", "forgetting", new Error("busy"))
  standings["mentat"] = "signedIn"
  expect(await access.signIn("mentat")).toMatchObject({ ok: true })
})

test("content that the product doesn't confirm stays hidden and can be tried again", async () => {
  const { access, standings, views, listener, change, shown, site } = realms({ mentat: new Error("offline") })
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "checking", load: "failed" })
  expect(views.close).toHaveBeenCalledWith("mentat")
  expect(shown()).toBeUndefined()
  expect(listener.keep).not.toHaveBeenCalled()
  standings["mentat"] = "signedIn"
  access.reload("mentat")
  await settled()
  expect(views.open).toHaveBeenCalledTimes(2)
})

test.each(["public", "noAccess"] as const)("a first sign-in that moves on to a %s page while it is checked shows that page", async landing => {
  const { access, change, shown, site } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  change("mentat", { load: "ready", landing })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "signIn" })
  expect(shown()).toBe("mentat")
})

test("a first sign-in that falls back to the form while it is checked shows the form", async () => {
  const { access, views, change, shown, site } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  change("mentat", { load: "ready", landing: "signIn" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "signIn" })
  expect(shown()).toBe("mentat")
  expect(views.close).not.toHaveBeenCalled()
})

test("an account without an organisation may read the product's public pages", async () => {
  const { access, views, change, site } = realms({ mentat: "refused" })
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "noAccess" })
  change("mentat", { load: "ready", landing: "public" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "signIn" })
  expect(views.forget).not.toHaveBeenCalled()
})

test("products that couldn't be saved are named until a later try works", async () => {
  const { access, listener, change } = realms()
  listener.keep.mockResolvedValueOnce({ ok: false, error: { code: "denied", reason: "Disk full", recovery: "retry" } })
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  expect(access.state).toMatchObject({ unsaved: "Disk full" })
  expect(listener.publish).toHaveBeenLastCalledWith(expect.objectContaining({ unsaved: "Disk full" }))
  access.open("mentat")
  await settled()
  expect(listener.keep).toHaveBeenLastCalledWith(["mentat"])
  expect(access.state.unsaved).toBeUndefined()
  access.open("mentat")
  await settled()
  expect(listener.keep).toHaveBeenCalledTimes(2)
})

test("one page that the member may not open doesn't take the product away", async () => {
  const { access, views, change, shown, site } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  change("mentat", { load: "ready", landing: "noAccess" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "member" })
  expect(shown()).toBe("mentat")
  expect(views.close).not.toHaveBeenCalled()
})

test("signing out on the site leaves its public page, and the product no longer counts as connected", async () => {
  const { access, standings, views, change, site } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  standings["mentat"] = "signedOut"
  change("mentat", { load: "ready", landing: "public" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "signIn" })
  expect(views.close).not.toHaveBeenCalled()
})

test("a late answer about an earlier page doesn't count", async () => {
  const answers: ((standing: Standing) => void)[] = []
  const { access, read, change, site } = realms()
  read.mockImplementation(() => new Promise(resolve => answers.push(resolve)))
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  change("mentat", { load: "ready", landing: "content" })
  answers[1]?.("signedIn")
  answers[0]?.("refused")
  await settled()
  expect(site("mentat")).toMatchObject({ access: "member" })
})

test("a site's failure reaches the window and ends with the next page", async () => {
  const { access, listener, views, change } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "failed", refused: { name: "elsewhere.test", signingIn: false } })
  expect(listener.publish).toHaveBeenLastCalledWith({
    open: [{ product: "mentat", access: "signIn", load: "failed", refused: { name: "elsewhere.test", signingIn: false } }], active: "mentat",
  })
  access.reload("mentat")
  expect(views.reload).toHaveBeenCalledExactlyOnceWith("mentat")
  change("mentat", { load: "loading" })
  expect(listener.publish).toHaveBeenLastCalledWith({ open: [{ product: "mentat", access: "signIn", load: "loading" }], active: "mentat" })
})

test("unknown products and tabs that aren't open are refused", async () => {
  const { access, views } = realms()
  expect(await access.signIn("other")).toMatchObject({ ok: false, error: { code: "unsupported" } })
  expect(access.open("mentat")).toMatchObject({ ok: false, error: { recovery: "signIn" } })
  expect(access.reload("mentat")).toMatchObject({ ok: false })
  expect(views.open).not.toHaveBeenCalled()
  expect(views.reload).not.toHaveBeenCalled()
})

test("a page that keeps failing can be left for the product's first one", async () => {
  const { access, views, change, site } = realms()
  expect(access.home("mentat")).toMatchObject({ ok: false })
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  change("mentat", { load: "failed", status: 500, away: true })
  expect(site("mentat")).toEqual({ product: "mentat", access: "member", load: "failed", status: 500, away: true })
  expect(access.home("mentat")).toMatchObject({ ok: true })
  expect(views.home).toHaveBeenCalledExactlyOnceWith("mentat")
  change("mentat", { load: "loading" })
  expect(site("mentat")).toEqual({ product: "mentat", access: "member", load: "loading" })
})

test("an error in place of the first page is named, and never ends a session that never began", async () => {
  const { access, views, change, site } = realms({ mentat: "signedOut" })
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content", status: 429 })
  await settled()
  expect(site("mentat")).toEqual({ product: "mentat", access: "checking", load: "failed", status: 429 })
  expect(views.close).toHaveBeenCalledWith("mentat")

  // Reload and the way home both let the product decide again, with nothing asked about a session.
  access.reload("mentat")
  expect(site("mentat")).toEqual({ product: "mentat", access: "checking", load: "loading" })
  expect(views.open).toHaveBeenCalledTimes(2)
  access.home("mentat")
  expect(views.open).toHaveBeenCalledTimes(3)
  expect(views.home).not.toHaveBeenCalled()
  await settled()
  change("mentat", { load: "ready", landing: "signIn" })
  expect(site("mentat")).toEqual({ product: "mentat", access: "signIn", load: "ready" })
})

test("a first page that comes although nobody is signed in is shown as the product sent it", async () => {
  const { access, change, shown, site } = realms({ mentat: "signedOut" })
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  expect(site("mentat")).toEqual({ product: "mentat", access: "signIn", load: "ready" })
  expect(shown()).toBe("mentat")
})

test("a kept sign-in that ended still says so, whatever error the page came with", async () => {
  const { access, change, site, standings } = realms()
  await access.restore(["mentat"])
  standings["mentat"] = "signedOut"
  change("mentat", { load: "ready", landing: "content", status: 429 })
  await settled()
  expect(site("mentat")).toEqual({ product: "mentat", access: "ended", load: "ready" })
})

const ROOM = { x: 0, y: 0, width: 10, height: 10 }

test("a page counts as on screen only while the member sees it, confirmed and loaded", async () => {
  const { access, change } = realms()
  await access.signIn("mentat")
  access.place(ROOM)
  change("mentat", { load: "ready", landing: "signIn" })
  expect(access.onScreen).toBeUndefined()
  change("mentat", { load: "ready", landing: "content" })
  expect(access.onScreen).toBeUndefined()
  await settled()
  expect(access.onScreen).toEqual({ id: "mentat", label: "Mentat" })
  change("mentat", { load: "loading" })
  expect([access.onScreen, access.interrupted]).toEqual([undefined, undefined])
  change("mentat", { load: "failed", status: 503 })
  expect([access.onScreen, access.interrupted]).toEqual([undefined, { id: "mentat", label: "Mentat" }])
  access.place(undefined)
  expect(access.interrupted).toBeUndefined()
  access.place(ROOM)
  change("mentat", { load: "ready", landing: "content" })
  access.place(undefined)
  expect([access.onScreen, access.interrupted]).toEqual([undefined, undefined])
  access.place(ROOM)
  await access.signIn("fuseki")
  expect(access.onScreen).toBeUndefined()
})

test("a visit needs a signed-in member, selects the tab and waits for the new page", async () => {
  const { access, views, change } = realms()
  const limit = AbortSignal.timeout(5000)
  expect(await access.visit("mentat", "https://mentat.business/dashboard", "agent", limit)).toMatchObject({ ok: false, error: { recovery: "signIn" } })
  for (const product of ["mentat", "fuseki"]) {
    await access.signIn(product)
    change(product, { load: "ready", landing: "content" })
    await settled()
  }
  access.place(ROOM)
  const visit = access.visit("mentat", "https://mentat.business/dashboard/work", "agent", limit)
  expect(views.visit).toHaveBeenCalledExactlyOnceWith("mentat", "https://mentat.business/dashboard/work", "agent")
  expect(access.state.active).toBe("mentat")
  let there = false
  const waiting = Promise.all([visit, access.seen("mentat", limit)]).then(() => { there = true })
  await settled()
  expect(there).toBe(false)
  change("mentat", { load: "ready", landing: "content" })
  await waiting
  expect(await visit).toMatchObject({ ok: true })
  change("mentat", { load: "loading" })
  const given = new AbortController()
  const stopped = access.settled("mentat", given.signal)
  given.abort(new Error("given up"))
  await expect(stopped).rejects.toThrow("given up")
})

test("a change that was held back is reported until one goes through or another page is asked for", async () => {
  const { access, listener, change, hold, site } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  hold("mentat", true)
  expect(site("mentat")).toMatchObject({ access: "member", load: "ready", held: true })
  const before = listener.publish.mock.calls.length
  hold("mentat", true)
  expect(listener.publish).toHaveBeenCalledTimes(before)
  hold("mentat", false)
  expect(site("mentat")).not.toHaveProperty("held")

  hold("mentat", true)
  change("mentat", { load: "loading" })
  expect(site("mentat")).not.toHaveProperty("held")
  // The page before it may have tried to save while it was left.
  hold("mentat", true)
  change("mentat", { load: "ready", landing: "content" })
  expect(site("mentat")).toMatchObject({ load: "ready", held: true })
})

test("the member can put the message about a stopped change away", async () => {
  const { access, change, hold, site } = realms()
  access.dismissHeld("mentat")
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  hold("mentat", true)
  access.dismissHeld("mentat")
  expect(site("mentat")).toEqual({ product: "mentat", access: "member", load: "ready" })
})

test("whoever measures use hears of every way out of an account, and of none while it stays", async () => {
  const { access, listener, change, standings } = realms()
  const enter = async () => {
    await access.signIn("mentat")
    change("mentat", { load: "ready", landing: "content" })
    await settled()
  }
  await enter()
  change("mentat", { load: "ready", landing: "public" })
  await settled()
  expect(listener.left).not.toHaveBeenCalled()
  // The site lands on its sign-in page, without any question to the product.
  change("mentat", { load: "ready", landing: "signIn" })
  expect(listener.left.mock.calls).toEqual([["mentat"]])
  for (const standing of ["signedOut", "refused"] as const) {
    standings["mentat"] = "signedIn"
    await enter()
    standings["mentat"] = standing
    change("mentat", { load: "ready", landing: "content" })
    await settled()
  }
  expect(listener.left).toHaveBeenCalledTimes(3)
})

test("a page with unsaved changes stays open and usable, and the visit says why", async () => {
  const { access, change, site } = realms()
  await access.signIn("mentat")
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  access.place(ROOM)
  const visit = () => access.visit("mentat", "https://mentat.business/dashboard/work", "member", AbortSignal.timeout(1000))
  const refused = visit()
  change("mentat", { load: "ready", stayed: true })
  expect(await refused).toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("unsaved changes") } })
  expect(site("mentat")).toMatchObject({ access: "member", load: "ready" })
  expect(access.onScreen).toEqual({ id: "mentat", label: "Mentat" })
  const saved = visit()
  change("mentat", { load: "ready", landing: "content" })
  expect(await saved).toMatchObject({ ok: true })
  // A link on the page leads nowhere for the same reason.
  expect(access.takeStayed("mentat")).toBe(false)
  change("mentat", { load: "ready", stayed: true })
  expect([access.takeStayed("mentat"), access.takeStayed("mentat")]).toEqual([true, false])
})
