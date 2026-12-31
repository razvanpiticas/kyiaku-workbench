import type { IncomingMessage, ServerResponse } from "node:http"

import { MEMBER, OTHER_MEMBER, ProductRealm, tokenOf } from "../fixtures/product-realm.ts"
import { ReleaseHost } from "../fixtures/release-host.ts"
import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { AGENTS, dataOf, textOf } from "./agent-session.ts"
import { LINKER, LINKER_LABEL, openRoutines, rowOf } from "./routines.ts"
import { expect, screen, siteOf, test as workbench } from "./workbench.ts"

/** Chromium itself keeps the cookies here, so nothing else answers for it. */
const test = workbench.extend<{ site: CookieSite, accounts: AccountsSite }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern.
  site: async ({}, use) => {
    const host = await ReleaseHost.start()
    await use(new CookieSite(host))
    await host.stop()
  },
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern.
  accounts: async ({}, use) => {
    const host = await ReleaseHost.start()
    await use(new AccountsSite(host))
    await host.stop()
  },
})
test.use({ network: true })

const ACCOUNTS = [MEMBER, OTHER_MEMBER]
const SECONDS = 300

/** A site that keeps its sign-in as the real ones do: in a cookie, with a new one at every look at its session address. */
class CookieSite {
  readonly realm = new ProductRealm("fuseki")
  readonly host: ReleaseHost
  /** Seconds that a token still lasts when the site gives it out. */
  left = SECONDS
  /** Holds back the answers of the session address, which no page here asks for. */
  held: Promise<unknown> | undefined
  waiting = 0
  #issued = 0

  constructor(host: ReleaseHost) {
    this.host = host
    host.products = [this.realm]
    host.intercept = (address, request, response) => this.#answer(address, request, response)
  }

  async #answer({ origin, pathname, href }: URL, { method, headers }: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const { product } = this.realm
    if (origin !== product.origin) return false
    const account = ACCOUNTS.find(({ id }) => headers.cookie?.includes(`session=${id}`))
    const keep = (id: string | undefined) => `session=${id === undefined ? "" : `${id}.${this.#issued += 1}`}; Max-Age=${id === undefined ? 0 : 86400}; Secure; HttpOnly; Path=/`
    const json = (value: unknown, cookie?: string) => {
      response.writeHead(200, { "content-type": "application/json", ...(cookie !== undefined && { "set-cookie": cookie }) }).end(JSON.stringify(value))
      return true
    }
    if (href === product.session) {
      if (this.held) {
        this.waiting += 1
        await this.held
        this.waiting -= 1
      }
      return json(account ? { accessToken: tokenOf(account, this.left) } : null, account && keep(account.id))
    }
    const chosen = /^\/api\/accounts\/([\w-]+)\/activate$/.exec(pathname)?.[1]
    if (method === "POST" && chosen !== undefined) return json({}, keep(chosen))
    if (method === "POST" && pathname === "/api/auth/signout") return json({}, keep(undefined))
    // Every other page is the one of whoever the cookie names.
    this.realm.member = account ? "member" : "signedOut"
    this.realm.account = account ?? MEMBER
    const { status = 200, headers: more, body } = await this.realm.answer(method ?? "GET", href, "")
    response.writeHead(status, { ...more }).end(body)
    return true
  }
}

test("#22 an answer that a switch or a sign-out overtook never puts the account before it back", async ({ computer, site, start }) => {
  const [, codex] = AGENTS
  site.realm.projects = [{ id: "KWB", name: "Workbench", records: ["First launch setup"] }]
  await computer.install(codex.command, { version: codex.version, signedIn: true })
  const { app, window } = await start({}, site.host.switches)
  await window.getByRole("radio", { name: "Codex" }).click()
  await window.getByRole("button", { name: "Set up later" }).click()
  const tab = window.getByRole("button", { name: "Fuseki", exact: true })
  await tab.click()
  const page = () => {
    const found = siteOf(app, site.realm)
    if (!found) throw new Error("Fuseki has no view")
    return found
  }
  await expect.poll(() => siteOf(app, site.realm)?.getByRole("heading").textContent()).toBe("Public page")
  const post = (path: string) => page().evaluate(address => fetch(address, { method: "POST" }).then(({ ok }) => ok), path)
  const become = (id: string) => post(`/api/accounts/${id}/activate`)
  const cookie = () => app.evaluate(async ({ session }, url) => (await session.fromPartition("persist:fuseki").cookies.get({ url, name: "session" }))[0]?.value ?? "", site.realm.product.session)

  await become(MEMBER.id)
  await page().evaluate(() => { location.href = "/dashboard" })
  await expect(tab).not.toHaveClass("out")
  await window.getByRole("button", { name: "Settings" }).click()
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, "Codex terminal")).toContainText("> ")
  const list = () => computer.ask("codex", "fuseki_list_work_items", { request: { projectKey: "KWB" } })
  const actedAs = () => site.realm.calls.flatMap(({ tool, account }) => tool === "list_work_items" ? [account] : [])
  expect(dataOf(await list())).toEqual({ records: ["First launch setup"] })
  // The site's answer about the first account renewed its cookie.
  expect(await cookie()).toMatch(new RegExp(`^${MEMBER.id}\\.\\d+$`))

  /** Lets the member act on the site while Workbench waits for its answer about the account before. */
  const during = async (act: () => Promise<unknown>) => {
    const { promise, resolve } = Promise.withResolvers<undefined>()
    // A new cookie makes Workbench ask again.
    site.held = promise
    await become(MEMBER.id)
    const asked = list()
    await expect.poll(() => site.waiting).toBeGreaterThan(0)
    await act()
    site.held = undefined
    resolve(undefined)
    return asked
  }
  const switched = await during(() => become(OTHER_MEMBER.id))
  expect(textOf(switched)).toContain("from member@example.test to other@example.test")
  expect(actedAs()).toEqual([MEMBER.id, OTHER_MEMBER.id])
  expect(await cookie()).toMatch(new RegExp(`^${OTHER_MEMBER.id}\\.`))

  const signedOut = await during(() => post("/api/auth/signout"))
  expect([signedOut.isError, textOf(signedOut)]).toEqual([true, "Nobody is signed in to Fuseki. The member can sign in on its tab."])
  expect(await cookie()).toBe("")
  expect(actedAs()).toHaveLength(2)
})

/**
 * A site that keeps several accounts signed in, as the real ones do: the one it works as in one cookie, and each of the
 * others in a cookie that only its own address gets. A sign-in is renewed with a key that counts once.
 */
class AccountsSite {
  readonly realm = new ProductRealm("mentat")
  readonly host: ReleaseHost
  /** Keys that came a second time. A real site ends such a sign-in. */
  readonly reused: string[] = []
  readonly #spent = new Set<string>()
  #issued = 0

  constructor(host: ReleaseHost) {
    this.host = host
    this.realm.member = "member"
    host.products = [this.realm]
    host.intercept = (address, request, response) => this.#answer(address, request, response)
  }

  #answer({ origin, pathname, href }: URL, { method = "GET", headers }: IncomingMessage, response: ServerResponse): Promise<boolean> {
    const { product } = this.realm
    if (origin !== product.origin) return Promise.resolve(false)
    const cookies = new Map((headers.cookie ?? "").split("; ").map(pair => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)] as const))
    const active = cookies.get("session")
    const places = (cookies.get("places") ?? "").split("|").filter(Boolean)
    const subjectOf = (key: string) => key.slice(0, key.lastIndexOf("."))
    const set = (name: string, value: string, path = "/") => `${name}=${value}; Max-Age=86400; Secure; HttpOnly; SameSite=Lax; Path=${path}`
    const park = (key: string, within: readonly string[]) => set(`place-${within.indexOf(subjectOf(key))}`, key, `/api/accounts/${within.indexOf(subjectOf(key))}`)
    const json = (value: unknown, changes: readonly string[] = [], status = 200) => {
      response.writeHead(status, { "content-type": "application/json", "set-cookie": [...changes] }).end(JSON.stringify(value))
      return Promise.resolve(true)
    }
    if (href === product.session) {
      const account = ACCOUNTS.find(({ id }) => active !== undefined && subjectOf(active) === id)
      if (!account || active === undefined) return json(null)
      if (this.#spent.has(active)) this.reused.push(active)
      this.#spent.add(active)
      return json({ accessToken: tokenOf(account, SECONDS) }, [set("session", `${account.id}.${this.#issued += 1}`)])
    }
    const signingIn = /^\/sign-in\/([\w-]+)$/.exec(pathname)?.[1]
    if (signingIn !== undefined) {
      const known = [...new Set([...places, signingIn])]
      return json({}, [set("places", known.join("|")), set("session", `${signingIn}.${this.#issued += 1}`), ...active === undefined ? [] : [park(active, known)]])
    }
    const [, slot, act] = /^\/api\/accounts(?:\/(\d)(\/activate)?)?$/.exec(pathname) ?? []
    if (pathname === "/api/accounts") return json({ activeSubject: active && subjectOf(active), parkedSlots: places.flatMap((id, index) => active !== undefined && subjectOf(active) === id ? [] : [index]) })
    if (slot !== undefined) {
      const kept = cookies.get(`place-${slot}`)
      if (method === "POST" && headers.origin !== product.origin) return json({}, [], 403)
      if (kept === undefined) return json({}, [], 404)
      if (act === undefined) return json({ subject: subjectOf(kept) })
      return json({ subject: subjectOf(kept), leftSlot: active === undefined ? null : places.indexOf(subjectOf(active)) }, [set("session", kept), ...active === undefined ? [] : [park(active, places)]])
    }
    response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><h1>${active === undefined ? "Public page" : subjectOf(active)}</h1>`)
    return Promise.resolve(true)
  }
}

test("a routine goes on as its own account when the member switches on the site, which keeps the new one", async ({ computer, accounts: site, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, work: "held" })
  const { realm, host } = site
  const project = { id: "11111111-1111-4111-8111-111111111111", name: "Workbench", records: ["Solo founders"] }
  realm.routines = [LINKER]
  realm.projects = [project]
  const { app, window } = await start({}, host.switches)
  await window.getByRole("button", { name: "Set up later" }).click()
  const tab = window.getByRole("button", { name: "Mentat", exact: true })
  await tab.click()
  const page = () => {
    const found = siteOf(app, realm)
    if (!found) throw new Error("Mentat has no view")
    return found
  }
  const post = (path: string) => page().evaluate(address => fetch(address, { method: "POST" }).then(({ ok }) => ok), path)
  const cookies = () => app.evaluate(async ({ session }) => Object.fromEntries((await session.fromPartition("persist:mentat").cookies.get({ domain: "mentat.business" })).map(({ name, value }) => [name, value])))
  await expect.poll(() => siteOf(app, realm)?.getByRole("heading").textContent()).toBe("Public page")
  await post(`/sign-in/${MEMBER.id}`)
  await page().evaluate(() => { location.href = "/dashboard" })
  await expect(tab).not.toHaveClass("out")

  await openRoutines(window)
  const row = rowOf(window, LINKER_LABEL)
  await row.getByRole("button", { name: "Run now" }).click()
  await expect.poll(async () => (await computer.work("claude")).length).toBe(1)
  await window.getByRole("button", { name: "Workspace" }).click()
  await post(`/sign-in/${OTHER_MEMBER.id}`)
  await page().evaluate(() => { location.reload() })
  await expect.poll(() => page().getByRole("heading").textContent()).toBe(OTHER_MEMBER.id)
  const { "place-0": parked } = await cookies()

  const change = (title: string) => computer.ask("claude", "mentat_update_entry", { request: { projectId: project.id, entryId: "22222222-2222-4222-8222-222222222222", title } })
  expect(await change("Makers")).not.toMatchObject({ isError: true })
  expect(realm.calls.filter(({ tool }) => tool === "update_entry").map(({ account }) => account)).toEqual([MEMBER.id])
  const after = await cookies()
  expect(after["session"]).toMatch(new RegExp(`^${OTHER_MEMBER.id}\\.`))
  expect(after["place-0"]).toMatch(new RegExp(`^${MEMBER.id}\\.`))
  expect(after["place-0"]).not.toBe(parked)

  await computer.ask("claude", "mentat_end_run", { request: { runId: realm.runner.starts[0]?.runId, outcome: "Completed", summary: "Done." } })
  await computer.release("claude")
  await openRoutines(window)
  await expect(row).toContainText("Completed")
  expect(realm.calls.filter(({ url }) => url.includes("/starts/")).map(({ account }) => account)).not.toContain(OTHER_MEMBER.id)

  // The member can go back to the account that the routine used meanwhile.
  await window.getByRole("button", { name: "Workspace" }).click()
  expect(await post("/api/accounts/0/activate")).toBe(true)
  await page().evaluate(() => { location.reload() })
  await expect.poll(() => page().getByRole("heading").textContent()).toBe(MEMBER.id)
  await expect.poll(async () => (await cookies())["session"]).toMatch(new RegExp(`^${MEMBER.id}\\.`))
  expect(site.reused).toEqual([])
})
