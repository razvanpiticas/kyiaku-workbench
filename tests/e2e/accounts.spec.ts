import type { IncomingMessage, ServerResponse } from "node:http"

import { MEMBER, OTHER_MEMBER, ProductRealm, tokenOf } from "../fixtures/product-realm.ts"
import { ReleaseHost } from "../fixtures/release-host.ts"
import { AGENTS, dataOf, textOf } from "./agent-session.ts"
import { expect, screen, siteOf, test as workbench } from "./workbench.ts"

/** Chromium itself keeps the cookies here, so nothing else answers for it. */
const test = workbench.extend<{ site: CookieSite }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright reads the fixture's dependencies from this pattern.
  site: async ({}, use) => {
    const host = await ReleaseHost.start()
    await use(new CookieSite(host))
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
