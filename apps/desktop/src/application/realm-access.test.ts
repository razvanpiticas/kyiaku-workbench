import type { Result, Site } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { RealmAccess, type Membership, type Memberships, type SiteViews, type Standing, type ViewChange } from "./realm-access.ts"

const PRODUCTS = [{ id: "mentat", label: "Mentat" }, { id: "fuseki", label: "Fuseki" }]

function realms(standings: Partial<Record<string, Standing | Error>> = {}) {
  const listeners = new Map<string, (change: ViewChange) => void>()
  const held = new Map<string, (held: boolean) => void>()
  const shown: (string | undefined)[] = []
  const views = {
    open: vi.fn<SiteViews["open"]>((product, _start, onChange, onHeld) => {
      listeners.set(product, onChange)
      held.set(product, onHeld)
    }),
    close: vi.fn<SiteViews["close"]>(),
    forget: vi.fn<SiteViews["forget"]>(() => Promise.resolve()),
    reload: vi.fn<SiteViews["reload"]>(),
    begin: vi.fn<SiteViews["begin"]>(),
    visit: vi.fn<SiteViews["visit"]>(),
    outdated: vi.fn<SiteViews["outdated"]>(),
    show: vi.fn<SiteViews["show"]>(product => { shown.push(product) }),
    place: vi.fn<SiteViews["place"]>(),
    focus: vi.fn<SiteViews["focus"]>(),
    keepsWork: vi.fn<SiteViews["keepsWork"]>(() => false),
  }
  const names: Record<string, string> = {}
  const read = vi.fn<Memberships["read"]>(product => {
    const standing = standings[product] ?? "signedIn"
    if (standing instanceof Error) return Promise.reject(standing)
    return Promise.resolve({ standing, ...(standing === "signedIn" && { account: { id: product, name: names[product] ?? "member@example.test" } }) })
  })
  const keep = vi.fn((_products: string[]): Promise<Result<unknown>> => Promise.resolve({ ok: true, value: undefined }))
  const listener = { publish: vi.fn(), left: vi.fn(), keep, failed: vi.fn() }
  const access = new RealmAccess({ products: PRODUCTS, views, memberships: { read }, listener })
  const change = (product: string, next: ViewChange) => listeners.get(product)?.(next)
  return {
    access, views, listener, read, standings, names, change,
    /** Chooses the tab of a product whose site knows the member, and waits for its page. */
    enter: async (product: string) => {
      access.open(product)
      await settled()
      change(product, { load: "ready", landing: "content" })
      await settled()
    },
    /** The first page that each view was opened with. */
    starts: () => views.open.mock.calls.map(([product, start]) => [product, start]),
    hold: (product: string, isHeld: boolean) => held.get(product)?.(isHeld),
    shown: () => shown.at(-1),
    site: (product: string): Site | undefined => access.state.tabs.find(site => site.product === product),
  }
}

/** Lets every answered check take effect. */
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

const ROOM = { x: 0, y: 0, width: 10, height: 10 }

test("every product has its tab from the start, and none is asked or opened before the member sees it", async () => {
  const { access, views, read } = realms()
  expect(access.state).toEqual({
    tabs: [{ product: "mentat", access: "signedOut", load: "loading" }, { product: "fuseki", access: "signedOut", load: "loading" }], active: "mentat",
  })
  // The hidden window of a version on trial draws its first screen too.
  access.place(ROOM)
  expect(read).not.toHaveBeenCalled()
  access.place(undefined)
  await access.restore([])
  expect(read).not.toHaveBeenCalled()
  access.place(ROOM)
  await settled()
  expect(read.mock.calls).toEqual([["mentat"]])
  access.place(undefined)
  access.place(ROOM)
  await settled()
  expect(views.open).toHaveBeenCalledOnce()
})

test("a tab without a sign-in opens the landing page, and choosing it again only selects it", async () => {
  const { access, starts, change, shown, site } = realms({ mentat: "signedOut", fuseki: "signedOut" })
  for (const product of ["fuseki", "mentat", "fuseki"]) {
    access.open(product)
    await settled()
  }
  expect(starts()).toEqual([["fuseki", "landing"], ["mentat", "landing"]])
  expect(shown()).toBe("fuseki")
  change("fuseki", { load: "ready", landing: "public" })
  await settled()
  expect(site("fuseki")).toEqual({ product: "fuseki", access: "signedOut", load: "ready" })
})

test("a product counts as connected, is shown and is kept only after it confirmed the member", async () => {
  const { access, listener, standings, change, shown, site } = realms({ mentat: "signedOut" })
  access.open("mentat")
  await settled()
  change("mentat", { load: "ready", landing: "signIn" })
  expect(site("mentat")).toMatchObject({ access: "signedOut", load: "ready" })
  expect(shown()).toBe("mentat")
  standings["mentat"] = "signedIn"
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

test("a sign-in that the landing page already has counts too", async () => {
  const { access, listener, standings, change, site } = realms({ mentat: "signedOut" })
  access.open("mentat")
  await settled()
  standings["mentat"] = "signedIn"
  change("mentat", { load: "ready", landing: "public" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "member" })
  expect(listener.keep).toHaveBeenCalledExactlyOnceWith(["mentat"])
})

test("a new account without an organisation reads the product's own page", async () => {
  const { access, views, listener, starts, change, shown, site } = realms({ mentat: "refused" })
  access.open("mentat")
  await settled()
  expect(starts()).toEqual([["mentat", "home"]])
  change("mentat", { load: "ready", landing: "noAccess" })
  expect(site("mentat")).toMatchObject({ access: "signedOut" })
  expect(shown()).toBe("mentat")
  expect(views.forget).not.toHaveBeenCalled()
  expect(listener.keep).not.toHaveBeenCalled()
})

test("a kept product is shown only after the product confirmed the member", async () => {
  const { access, views, starts, change, shown, site } = realms()
  const restored = access.restore(["fuseki", "gone"])
  expect(site("fuseki")).toEqual({ product: "fuseki", access: "checking", load: "loading" })
  expect(access.state.active).toBe("fuseki")
  expect(views.open).not.toHaveBeenCalled()
  await restored
  expect(starts()).toEqual([["fuseki", "home"]])
  expect(shown()).toBeUndefined()
  change("fuseki", { load: "ready", landing: "content" })
  await settled()
  expect(site("fuseki")).toMatchObject({ access: "member" })
  expect(shown()).toBe("fuseki")
})

test("each kept product gets its own answer, and both tabs stay", async () => {
  const { access, views, listener, starts, change, site } = realms({ mentat: "signedOut", fuseki: "refused" })
  await access.restore(["mentat", "fuseki"])
  await settled()
  expect(site("mentat")).toEqual({ product: "mentat", access: "signedOut", load: "loading" })
  expect(site("fuseki")).toEqual({ product: "fuseki", access: "denied", load: "loading" })
  expect(views.forget).toHaveBeenCalledExactlyOnceWith("fuseki")
  expect(starts()).toEqual([["mentat", "landing"], ["fuseki", "landing"]])
  expect(listener.keep).toHaveBeenLastCalledWith([])
  expect(access.state.active).toBe("mentat")
  // The refusal stays in view on the public pages, and goes once the member signs in again.
  change("fuseki", { load: "ready", landing: "public" })
  await settled()
  expect(site("fuseki")).toMatchObject({ access: "denied", load: "ready" })
  change("fuseki", { load: "ready", landing: "signIn" })
  expect(site("fuseki")).toMatchObject({ access: "signedOut" })
})

test("a kept session that turns out to be over leads to the landing page without showing another one", async () => {
  const { access, views, starts, listener, change, shown, site } = realms()
  await access.restore(["mentat"])
  expect(shown()).toBeUndefined()
  change("mentat", { load: "ready", landing: "signIn" })
  expect(site("mentat")).toMatchObject({ access: "signedOut", load: "loading" })
  expect(views.close).toHaveBeenCalledWith("mentat")
  expect(starts()).toEqual([["mentat", "home"], ["mentat", "landing"]])
  expect(listener.keep).toHaveBeenLastCalledWith([])
})

test("an unreachable product takes nothing away and can be tried again", async () => {
  const { access, listener, standings, starts, site } = realms({ mentat: new Error("offline") })
  await access.restore(["mentat"])
  expect(site("mentat")).toEqual({ product: "mentat", access: "checking", load: "failed" })
  expect(listener.failed).toHaveBeenCalledExactlyOnceWith("mentat", "checking", new Error("offline"))
  expect(listener.keep).not.toHaveBeenCalled()
  for (const again of [() => access.reload("mentat"), () => access.open("mentat"), () => access.home("mentat")]) {
    again()
    expect(site("mentat")).toEqual({ product: "mentat", access: "checking", load: "loading" })
    await settled()
    expect(site("mentat")).toMatchObject({ load: "failed" })
  }
  standings["mentat"] = "signedIn"
  access.reload("mentat")
  await settled()
  expect(starts()).toEqual([["mentat", "home"]])
})

test("revoked content disappears when the tab is opened again, and the landing page waits until the account's session is gone", async () => {
  const { access, standings, views, listener, starts, change, enter, site } = realms()
  let cleared = () => {}
  views.forget.mockImplementation(() => new Promise(resolve => { cleared = resolve }))
  await enter("mentat")
  standings["mentat"] = "refused"
  access.open("mentat")
  await settled()
  expect(site("mentat")).toEqual({ product: "mentat", access: "denied", load: "loading" })
  expect(views.forget).toHaveBeenCalledExactlyOnceWith("mentat")
  expect(access.state.active).toBe("mentat")
  expect(listener.keep).toHaveBeenLastCalledWith([])
  for (const again of [access.open("mentat"), access.reload("mentat")]) expect(again).toMatchObject({ ok: true })
  await settled()
  expect(starts()).toEqual([["mentat", "home"]])
  cleared()
  await settled()
  expect(starts()).toEqual([["mentat", "home"], ["mentat", "landing"]])

  // A session that couldn't be cleared opens the site again. The product's own answer still comes first.
  views.forget.mockRejectedValue(new Error("busy"))
  listener.publish.mockClear()
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "denied" })
  expect(listener.publish.mock.calls.flatMap(([{ tabs }]) => tabs.map(({ access }: Site) => access))).not.toContain("member")
  expect(listener.failed).toHaveBeenCalledExactlyOnceWith("mentat", "forgetting", new Error("busy"))
})

test("content that the product doesn't confirm stays hidden and can be tried again", async () => {
  const { access, standings, views, listener, change, shown, site } = realms({ mentat: "signedOut" })
  access.open("mentat")
  await settled()
  standings["mentat"] = new Error("offline")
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
  const { access, change, shown, site } = realms({ mentat: "signedOut" })
  access.open("mentat")
  await settled()
  change("mentat", { load: "ready", landing: "content" })
  change("mentat", { load: "ready", landing })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "signedOut" })
  expect(shown()).toBe("mentat")
})

test("a first sign-in that falls back to the form while it is checked shows the form", async () => {
  const { access, starts, change, shown, site } = realms({ mentat: "signedOut" })
  access.open("mentat")
  await settled()
  change("mentat", { load: "ready", landing: "content" })
  change("mentat", { load: "ready", landing: "signIn" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "signedOut" })
  expect(shown()).toBe("mentat")
  expect(starts()).toEqual([["mentat", "landing"]])
})

test("an account without an organisation may read the product's public pages", async () => {
  const { access, views, change, site } = realms({ mentat: "refused" })
  access.open("mentat")
  await settled()
  change("mentat", { load: "ready", landing: "noAccess" })
  change("mentat", { load: "ready", landing: "public" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "signedOut" })
  expect(views.forget).not.toHaveBeenCalled()
})

test("products that couldn't be saved are named until a later try works", async () => {
  const { access, listener, enter } = realms()
  listener.keep.mockResolvedValueOnce({ ok: false, error: { code: "denied", reason: "Disk full", recovery: "retry" } })
  await enter("mentat")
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
  const { views, change, enter, shown, site } = realms()
  await enter("mentat")
  change("mentat", { load: "ready", landing: "noAccess" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "member" })
  expect(shown()).toBe("mentat")
  expect(views.close).not.toHaveBeenCalled()
})

test("signing out on the site leaves its public page, and the product no longer counts as connected", async () => {
  const { standings, views, listener, change, enter, site } = realms()
  await enter("mentat")
  standings["mentat"] = "signedOut"
  change("mentat", { load: "ready", landing: "public" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "signedOut", load: "ready" })
  expect(views.close).not.toHaveBeenCalled()
  // The next start has nobody to ask about.
  expect(listener.keep).toHaveBeenLastCalledWith([])
})

test("content that outlives the sign-in makes room for the landing page", async () => {
  const { access, standings, starts, enter, site } = realms()
  await enter("mentat")
  standings["mentat"] = "signedOut"
  access.open("mentat")
  await settled()
  expect(site("mentat")).toMatchObject({ access: "signedOut", load: "loading" })
  expect(starts()).toEqual([["mentat", "home"], ["mentat", "landing"]])
})

test("a page that keeps the member's work stays when the sign-in ended, and counts again once it is back", async () => {
  const { access, standings, views, listener, enter, site } = realms()
  await enter("mentat")
  views.keepsWork.mockReturnValue(true)
  standings["mentat"] = "signedOut"
  access.open("fuseki")
  access.open("mentat")
  await settled()
  expect(site("mentat")).toEqual({ product: "mentat", access: "member", load: "ready" })
  expect(views.close).not.toHaveBeenCalled()
  expect(listener.left).not.toHaveBeenCalled()
  standings["mentat"] = "signedIn"
  access.open("mentat")
  await settled()
  expect(site("mentat")).toMatchObject({ access: "member", account: "member@example.test" })
})

test("a late answer about an earlier page doesn't count", async () => {
  const answers: ((membership: Membership) => void)[] = []
  const { access, read, change, site } = realms()
  access.open("mentat")
  await settled()
  read.mockImplementation(() => new Promise(resolve => answers.push(resolve)))
  change("mentat", { load: "ready", landing: "content" })
  change("mentat", { load: "ready", landing: "content" })
  answers[1]?.({ standing: "signedIn" })
  answers[0]?.({ standing: "refused" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "member" })
})

test("a site's failure reaches the window and ends with the next page", async () => {
  const { access, views, change, site } = realms({ mentat: "signedOut" })
  access.open("mentat")
  await settled()
  change("mentat", { load: "failed", refused: { name: "elsewhere.test", signingIn: false } })
  expect(site("mentat")).toEqual({ product: "mentat", access: "signedOut", load: "failed", refused: { name: "elsewhere.test", signingIn: false } })
  access.reload("mentat")
  expect(views.reload).toHaveBeenCalledExactlyOnceWith("mentat")
  change("mentat", { load: "loading" })
  expect(site("mentat")).toEqual({ product: "mentat", access: "signedOut", load: "loading" })
})

test("unknown products are refused", () => {
  const { access, views } = realms()
  for (const ask of ["open", "reload", "home"] as const) expect(access[ask]("other")).toMatchObject({ ok: false, error: { code: "unsupported" } })
  expect(views.open).not.toHaveBeenCalled()
  expect(views.reload).not.toHaveBeenCalled()
})

test("a page that keeps failing can be left for the product's first one", async () => {
  const { access, views, change, enter, site } = realms({ fuseki: "signedOut" })
  await enter("mentat")
  change("mentat", { load: "failed", status: 500, away: true })
  expect(site("mentat")).toEqual({ product: "mentat", access: "member", account: "member@example.test", load: "failed", status: 500, away: true })
  expect(access.home("mentat")).toMatchObject({ ok: true })
  expect(views.begin).toHaveBeenCalledExactlyOnceWith("mentat", "home")
  change("mentat", { load: "loading" })
  expect(site("mentat")).toEqual({ product: "mentat", access: "member", account: "member@example.test", load: "loading" })
  access.open("fuseki")
  await settled()
  access.home("fuseki")
  expect(views.begin).toHaveBeenLastCalledWith("fuseki", "landing")
})

test("an error in place of the first page is named, and never ends a session that never began", async () => {
  const { access, views, starts, change, site } = realms({ mentat: "signedOut" })
  access.open("mentat")
  await settled()
  change("mentat", { load: "ready", landing: "content", status: 429 })
  await settled()
  expect(site("mentat")).toEqual({ product: "mentat", access: "checking", load: "failed", status: 429 })
  expect(views.close).toHaveBeenCalledWith("mentat")
  access.reload("mentat")
  await settled()
  expect(site("mentat")).toEqual({ product: "mentat", access: "signedOut", load: "loading" })
  expect(starts()).toEqual([["mentat", "landing"], ["mentat", "landing"]])
})

test("a first page that comes although nobody is signed in is shown as the product sent it", async () => {
  const { access, change, shown, site } = realms({ mentat: "signedOut" })
  access.open("mentat")
  await settled()
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  expect(site("mentat")).toEqual({ product: "mentat", access: "signedOut", load: "ready" })
  expect(shown()).toBe("mentat")
})

test("a kept sign-in that ended leads to the landing page, whatever error the page came with", async () => {
  const { access, change, starts, standings } = realms()
  await access.restore(["mentat"])
  standings["mentat"] = "signedOut"
  change("mentat", { load: "ready", landing: "content", status: 429 })
  await settled()
  expect(starts()).toEqual([["mentat", "home"], ["mentat", "landing"]])
})

test("a page counts as on screen only while the member sees it, confirmed and loaded", async () => {
  const { access, change, standings } = realms({ mentat: "signedOut" })
  access.open("mentat")
  await settled()
  access.place(ROOM)
  change("mentat", { load: "ready", landing: "signIn" })
  expect(access.onScreen).toBeUndefined()
  standings["mentat"] = "signedIn"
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
  access.open("fuseki")
  expect(access.onScreen).toBeUndefined()
})

test("a visit needs a signed-in member, selects the tab and waits for the new page", async () => {
  const { access, views, change, enter } = realms()
  const limit = AbortSignal.timeout(5000)
  expect(await access.visit("mentat", "https://mentat.business/dashboard", "agent", limit)).toMatchObject({ ok: false, error: { recovery: "signIn" } })
  for (const product of ["mentat", "fuseki"]) await enter(product)
  access.place(ROOM)
  const visit = access.visit("mentat", "https://mentat.business/dashboard/work", "agent", limit)
  expect(views.visit).toHaveBeenCalledExactlyOnceWith("mentat", "https://mentat.business/dashboard/work", "agent", false)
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
  const { listener, change, enter, hold, site } = realms()
  await enter("mentat")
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
  const { access, enter, hold, site } = realms()
  access.dismissHeld("mentat")
  await enter("mentat")
  hold("mentat", true)
  access.dismissHeld("mentat")
  expect(site("mentat")).toEqual({ product: "mentat", access: "member", account: "member@example.test", load: "ready" })
})

test("whoever measures use hears of every way out of an account, and of none while it stays", async () => {
  const { listener, change, enter, standings } = realms()
  await enter("mentat")
  change("mentat", { load: "ready", landing: "public" })
  await settled()
  expect(listener.left).not.toHaveBeenCalled()
  // The site lands on its sign-in page, without any question to the product.
  change("mentat", { load: "ready", landing: "signIn" })
  expect(listener.left.mock.calls).toEqual([["mentat"]])
  for (const standing of ["signedOut", "refused"] as const) {
    standings["mentat"] = "signedIn"
    change("mentat", { load: "ready", landing: "content" })
    await settled()
    standings["mentat"] = standing
    change("mentat", { load: "ready", landing: "content" })
    await settled()
  }
  expect(listener.left).toHaveBeenCalledTimes(3)
})

test("a page with unsaved changes stays open and usable, and the visit says why", async () => {
  const { access, change, enter, site } = realms()
  await enter("mentat")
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

test("a tab names the account that is signed in, and follows a switch on the site", async () => {
  const { access, enter, change, names, site } = realms()
  await enter("mentat")
  expect(site("mentat")).toMatchObject({ access: "member", account: "member@example.test" })
  // The site's cookies tell of it first, and its next page confirms it.
  access.identified("mentat", "other@example.test")
  expect(site("mentat")).toMatchObject({ access: "member", account: "other@example.test" })
  names["mentat"] = "other@example.test"
  change("mentat", { load: "ready", landing: "content" })
  await settled()
  expect(site("mentat")).toMatchObject({ access: "member", account: "other@example.test" })
  // Until the site's own page says so, nothing on screen is taken away.
  access.identified("mentat", undefined)
  expect(site("mentat")).not.toHaveProperty("account")
  expect(site("mentat")).toMatchObject({ access: "member", load: "ready" })
})

test("an account on a site that nobody confirmed names no tab", () => {
  const { access, site } = realms()
  access.identified("fuseki", "member@example.test")
  expect(site("fuseki")).toEqual({ product: "fuseki", access: "signedOut", load: "loading" })
})

test("signing in opens the member's first page, which leads a stranger to the site's own sign-in", async () => {
  const { access, standings, starts, views, enter, change, site } = realms()
  standings["fuseki"] = "signedOut"
  access.signIn("fuseki")
  expect(starts()).toEqual([["fuseki", "home"]])
  expect(access.state.active).toBe("fuseki")
  change("fuseki", { load: "ready", landing: "signIn" })
  expect(site("fuseki")).toMatchObject({ access: "signedOut", load: "ready" })
  // A tab that shows the landing page goes on from there.
  access.signIn("fuseki")
  expect(views.begin).toHaveBeenCalledExactlyOnceWith("fuseki", "home")
  // Whoever is signed in keeps the page.
  await enter("mentat")
  views.begin.mockClear()
  access.signIn("mentat")
  expect(views.begin).not.toHaveBeenCalled()
  expect(access.state.active).toBe("mentat")
  // The site's cookies say already that nobody is, and its page doesn't know yet.
  access.identified("mentat", undefined)
  access.signIn("mentat")
  expect(views.begin).toHaveBeenCalledExactlyOnceWith("mentat", "home")
  expect(access.signIn("other")).toMatchObject({ ok: false })
})

test("only a product whose tab was opened hears that its page is outdated", async () => {
  const { access, views, enter } = realms()
  access.outdated("fuseki", "changed")
  expect(views.outdated).not.toHaveBeenCalled()
  await enter("fuseki")
  access.outdated("fuseki", "changed")
  expect(views.outdated).toHaveBeenCalledExactlyOnceWith("fuseki", "changed")
})

test("the page hears why it is outdated: a change, or another account", async () => {
  const { access, views, enter } = realms()
  await enter("fuseki")
  access.outdated("fuseki", "account")
  expect(views.outdated).toHaveBeenCalledExactlyOnceWith("fuseki", "account")
})
