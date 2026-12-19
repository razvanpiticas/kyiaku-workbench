import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import { chromium, type Browser, type ElectronApplication, type Page } from "@playwright/test"

import { expect, recordBrowser, row, slotOf, test, views } from "../e2e/workbench.ts"
import { accountOf, hideAccount, LIVE_PRODUCTS, signInWith, type LiveProduct } from "./accounts.ts"

test.use({ network: true })

const CONNECTED = ".status .connected"
const SCREENS = "artifacts/screens/live"

/** The live site inside the app. */
async function siteOf(app: ElectronApplication, { origin, identity }: LiveProduct): Promise<Page> {
  const find = () => app.context().pages().find(page =>
    page.url().startsWith(`${origin}/`) || page.url().startsWith(`${identity.origin}${identity.path}`))
  await expect.poll(() => find() !== undefined, { timeout: 30_000 }).toBe(true)
  const page = find()
  if (!page) throw new Error("The site has no view")
  return page
}

/** One picture of the window with the site in its place. Playwright takes them apart. */
async function picture(browser: Browser, app: ElectronApplication, window: Page, site: Page | undefined, name: string): Promise<void> {
  const place = (await views(app)).find(({ visible }) => visible)?.bounds
  const url = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`
  const shell = url(await window.screenshot())
  const inside = site && place ? url(await site.screenshot()) : undefined
  const { width, height } = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const canvas = await browser.newPage({ viewport: { width, height } })
  await canvas.setContent(`<body style="margin:0"><img src="${shell}" style="position:absolute;width:${width}px;height:${height}px">
    ${inside && place ? `<img src="${inside}" style="position:absolute;left:${place.x}px;top:${place.y}px;width:${place.width}px;height:${place.height}px">` : ""}`)
  await canvas.screenshot({ path: `${SCREENS}/${name}.png` })
  await canvas.close()
}

/** Requests the sites send by themselves while a member signs in or only looks around. */
const SIGN_IN = /^POST https:\/\/(keycloak\.quantarcane\.io\/realms\/\w+\/login-actions\/authenticate|[\w.]+\/api\/auth\/[\w/]+)$/

/** Stops and notes everything a site sends to its services except reads, so this test can't change a record. */
async function refuseWrites(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ session }, ids) => {
    const writes: string[] = []
    Object.assign(globalThis, { writes })
    for (const id of ids) {
      session.fromPartition(`persist:${id}`).webRequest.onBeforeRequest((details, decide) => {
        const { origin, pathname, host } = new URL(details.url)
        const reads = ["GET", "HEAD", "OPTIONS"].includes(details.method)
        if (!reads) writes.push(`${details.method} ${origin}${pathname}`)
        const { removed } = globalThis as unknown as { removed?: { membership: string, answer: string } }
        if (removed?.membership === details.url) decide({ redirectURL: removed.answer })
        else decide({ cancel: !reads && host.startsWith("gateway.") })
      })
    }
  }, LIVE_PRODUCTS.map(({ id }) => id))
  return () => app.evaluate(() => (globalThis as unknown as { writes: string[] }).writes)
}

/** Lets the app hear that a product no longer admits the account, which a test login can't go through for real. */
async function removeMember(app: ElectronApplication, { membership }: LiveProduct): Promise<Server> {
  // It looks at nothing in the request.
  const server = createServer((_request, response) => response.end(JSON.stringify({ hasTenant: false })))
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const answer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  await app.evaluate((_electron, removed) => void Object.assign(globalThis, { removed }), { membership, answer })
  return server
}

const resize = (app: ElectronApplication, width: number, height: number) =>
  app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height), { width, height })
/** Cuts one product off the real network and back, by sending its requests to a port where nobody listens. */
const online = (app: ElectronApplication, { id }: LiveProduct, on: boolean) => app.evaluate(async ({ session }, [product, proxy]) => {
  const realm = session.fromPartition(`persist:${product}`)
  await realm.setProxy(proxy === undefined ? { mode: "system" } : { proxyRules: proxy })
  await realm.closeAllConnections()
}, [id, on ? undefined : "http://127.0.0.1:9"] as const)
const [MENTAT, FUSEKI, BENEVOX] = LIVE_PRODUCTS
const WITH_AGENTS = LIVE_PRODUCTS.filter(({ agentAccess }) => agentAccess)

test("#12 #13 #14 #19 #20 #21 #29 the three live products, read only", async ({ start }) => {
  if (!MENTAT || !FUSEKI || !BENEVOX) throw new Error("A product is missing")
  const browser = await chromium.launch({ channel: "msedge" })
  let { app, window } = await start()
  let writes = await refuseWrites(app)
  const restart = async () => {
    // Nothing but the sign-ins themselves was sent.
    expect((await writes()).filter(write => !SIGN_IN.test(write))).toEqual([])
    await app.close()
    ;({ app, window } = await start())
    writes = await refuseWrites(app)
  }
  const tab = (label: string) => window.getByRole("button", { name: label, exact: true })
  const connected = (count: number) =>
    expect(window.locator(CONNECTED)).toHaveText(count === 1 ? "1 product connected" : `${count} products connected`, { timeout: 45_000 })
  const look = async (product: LiveProduct, name: string) => {
    const site = await siteOf(app, product)
    await hideAccount(site, product, await accountOf(app, product))
    await picture(browser, app, window, site, name)
  }

  await test.step("#12 each product takes its own email and password inside the app", async () => {
    await window.getByRole("button", { name: "Set up later" }).click()
    for (const [index, product] of LIVE_PRODUCTS.entries()) {
      if (index > 0) await window.getByRole("button", { name: "Sign in to another product" }).click()
      await window.getByRole("button", { name: `Sign in to ${product.label}` }).click()
      const site = await siteOf(app, product)
      await site.locator("#username").waitFor()
      await picture(browser, app, window, site, `12-sign-in-${product.id}`)
      if (product === MENTAT) {
        await site.evaluate(() => document.querySelector<HTMLElement>("a[href*='/broker/google/']")?.click())
        await expect(window.getByText("Google can’t open here.")).toBeVisible()
        await expect(window.getByRole("button", { name: "Continue in browser" })).toBeVisible()
        await picture(browser, app, window, site, "12-google-refused")
        // Nobody has this account, so no login gets a failed attempt.
        await signInWith({ ...product, username: "nobody@example.test", password: "wrong" }, site)
        await expect.poll(() => new URL(site.url()).pathname, { timeout: 20_000 }).toMatch(/\/login-actions\/authenticate$/)
        await window.getByRole("button", { name: "Reload website" }).click()
        await expect.poll(() => new URL(site.url()).pathname, { timeout: 20_000 }).toMatch(/\/protocol\/openid-connect\/auth$/)
        await expect(site.locator("#username")).toHaveValue("")
      }
      await signInWith(product, site)
      await connected(index + 1)
      await expect.poll(() => new URL(site.url()).pathname).toMatch(/^\/dashboard/)
      await site.waitForTimeout(3000)
      await look(product, `12-signed-in-${product.id}`)
    }
  })

  await test.step("#13 each agent gets its own access to Mentat and Fuseki in the member's browser", async () => {
    const opened = await recordBrowser(app)
    await window.getByRole("button", { name: "Settings" }).click()
    await expect(row(window, BENEVOX.id)).toHaveCount(0)
    for (const agent of ["Claude Code", "Codex"]) {
      await window.getByRole("radio", { name: agent }).click()
      for (const product of WITH_AGENTS) {
        const before = (await opened()).length
        await expect(row(window, product.id)).toContainText("Disconnected")
        await row(window, product.id).getByRole("button", { name: "Connect" }).click()
        await expect.poll(async () => (await opened()).length, { timeout: 20_000 }).toBe(before + 1)
        const context = await browser.newContext()
        const page = await context.newPage()
        await page.goto((await opened())[before] ?? "")
        await page.locator("#username").waitFor()
        await signInWith(product, page)
        await page.getByText("You can close this page and return to Workbench.").waitFor()
        await context.close()
        await expect(row(window, product.id)).toContainText(/Ready.*Test/, { timeout: 30_000 })
        await expect.poll(async () => (await row(window, product.id).locator(".detail").textContent()) === product.username).toBe(true)
      }
    }
    // The second agent's access left the first one's intact.
    await window.getByRole("radio", { name: "Claude Code" }).click()
    for (const product of WITH_AGENTS) {
      await row(window, product.id).getByRole("button", { name: "Test" }).click()
      await expect(row(window, product.id)).toContainText("Testing…")
      await expect(row(window, product.id)).toContainText(/Ready.*Test/, { timeout: 30_000 })
    }
    for (const product of WITH_AGENTS) await hideAccount(window, product, [])
    await picture(browser, app, window, undefined, "13-access-ready")
    await window.getByRole("button", { name: "Workspace", exact: true }).click()
  })

  await test.step("#34 Routines reads what Mentat and Fuseki have scheduled", async () => {
    await window.getByRole("button", { name: "Routines", exact: true }).click()
    const list = window.getByRole("region", { name: "Routines on this computer" })
    const rows = list.getByRole("listitem")
    await expect(list.getByText("Checking…")).toBeHidden({ timeout: 30_000 })
    await expect(rows.first().or(list.getByText("No routines available"))).toBeVisible()
    // Neither product failed, refused the agent or counts as not connected.
    await expect(list.getByRole("alert")).toHaveCount(0)
    await expect(list.getByText("in Settings to see its routines.")).toHaveCount(0)
    const names = await rows.evaluateAll(items => items.map(item => item.querySelector("strong")?.textContent ?? ""))
    expect(names.every(name => /^(Mentat|Fuseki) · .+ · .+/.test(name))).toBe(true)
    test.info().annotations.push(...WITH_AGENTS.map(({ label }) => ({ type: `${label} routines`, description: String(names.filter(name => name.startsWith(label)).length) })))
    await picture(browser, app, window, undefined, "34-routines")
    await window.getByRole("button", { name: "Workspace", exact: true }).click()
  })

  await test.step("#21 the sites' own controls", async () => {
    await tab("Benevox").click()
    const site = await siteOf(app, BENEVOX)
    const production = site.getByRole("button", { name: "Production" })
    if (await site.getByRole("link", { name: "Videos", exact: true }).count() === 0) await production.click()
    await site.getByRole("link", { name: "Videos", exact: true }).click()
    await expect(site.getByRole("heading", { name: "Videos", exact: true })).toBeVisible({ timeout: 20_000 })
    await site.getByRole("radio", { name: "Table" }).click()
    await expect(site.getByRole("table")).toBeVisible()
    const rows = site.locator("tbody tr")
    const all = await rows.count()
    expect(all).toBeGreaterThan(1)
    const title = (await rows.first().getByRole("link").first().textContent()) ?? ""
    await site.getByLabel("Search").fill(title)
    await expect.poll(() => rows.count()).toBeLessThan(all)
    await expect(rows.first()).toContainText(title)
    await expect.poll(() => new URL(site.url()).searchParams.get("q")).toBe(title)
    await look(BENEVOX, "21-benevox-search")
    await site.getByLabel("Search").fill("")
    await site.getByLabel("State").click()
    await site.getByRole("option", { name: "Scripting" }).click()
    await expect.poll(() => rows.count()).toBeLessThan(all)
    await look(BENEVOX, "21-benevox-state-filter")
    await rows.first().getByRole("link").first().click()
    await expect.poll(() => new URL(site.url()).pathname).toMatch(/\/videos\/[0-9a-f-]{36}$/)
    await expect(site.locator("main h1")).toBeVisible({ timeout: 20_000 })
    await look(BENEVOX, "21-benevox-details")
    await site.goBack()
    await site.getByRole("radio", { name: "Board" }).click()
    await expect(site.locator("article").first()).toBeVisible()
    await look(BENEVOX, "21-benevox-board")
    await site.getByRole("button", { name: "New video" }).click()
    const dialog = site.getByRole("dialog", { name: "New video" })
    await dialog.getByRole("button", { name: "Create" }).click()
    await expect(dialog.locator("[aria-invalid=true]").first()).toBeVisible()
    await look(BENEVOX, "21-benevox-new-video-refused")
    await site.keyboard.press("Escape")
    await expect(dialog).toBeHidden()

    // Benevox lists everything at once. Fuseki's runs come in pages.
    await tab("Fuseki").click()
    const fuseki = await siteOf(app, FUSEKI)
    await fuseki.getByRole("link", { name: "Runs", exact: true }).click()
    const next = fuseki.getByRole("button", { name: /^Next/ })
    await expect(next).toBeEnabled({ timeout: 20_000 })
    const previous = fuseki.getByRole("button", { name: /^Previous/ })
    await expect(previous).toBeDisabled()
    await next.click()
    await expect(previous).toBeEnabled({ timeout: 20_000 })
    await look(FUSEKI, "21-fuseki-second-page")
    await expect(window.getByRole("button", { name: "Agents and tools" })).toBeEnabled()
  })

  await test.step("#19 #20 the window changes around the live site, which keeps its own theme and place", async () => {
    await tab("Benevox").click()
    const site = await siteOf(app, BENEVOX)
    await site.getByRole("button", { name: "Choose color theme" }).click()
    await site.getByRole("menuitem", { name: "Dark" }).click()
    const state = () => site.evaluate(() => [location.href, document.documentElement.classList.contains("dark")])
    const before = await state()
    expect(before[1]).toBe(true)
    for (const [width, height] of [[1440, 900], [1586, 992], [1280, 720], [1920, 1080], [390, 844]] as const) {
      await resize(app, width, height)
      await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
      const { x } = await slotOf(window)
      const inner = await window.evaluate(() => innerWidth)
      expect(Math.abs(x - (width === 390 ? inner * 0.47 : Math.min(740, Math.max(436, inner * 0.36))))).toBeLessThan(1.5)
      await site.waitForTimeout(500)
      await look(BENEVOX, `19-workspace-${width}`)
    }
    await resize(app, 1440, 900)
    await window.getByRole("button", { name: "Console options" }).click()
    await window.getByRole("button", { name: "Larger terminal text" }).click()
    await expect(window.locator("#workbench")).toHaveClass("larger")
    await look(BENEVOX, "20-larger-text")
    await window.getByRole("button", { name: "Full screen", exact: true }).click()
    await expect(window.getByRole("button", { name: "Exit full screen" })).toBeVisible()
    await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
    await site.waitForTimeout(500)
    await look(BENEVOX, "20-full-screen")
    await app.evaluate(({ webContents }) => {
      const contents = webContents.getAllWebContents().find(candidate => candidate.getURL().startsWith("https://benevox.dev"))
      contents?.focus()
      contents?.sendInputEvent({ type: "keyDown", keyCode: "Escape" })
    })
    await expect(window.getByRole("button", { name: "Full screen", exact: true })).toBeVisible()
    expect(await state()).toEqual(before)
  })

  await test.step("#29 each site explains a lost connection and comes back with Reload", async () => {
    for (const product of LIVE_PRODUCTS) {
      await tab(product.label).click()
      const site = await siteOf(app, product)
      const address = site.url()
      await online(app, product, false)
      await window.getByRole("button", { name: "Reload website" }).click()
      await expect(window.getByRole("heading", { name: `Couldn’t load ${product.label}` })).toBeVisible()
      await expect(window.getByText("The connection was interrupted. Try loading the page again.")).toBeVisible()
      await window.screenshot({ path: `${SCREENS}/29-interrupted-${product.id}.png` })
      const other = LIVE_PRODUCTS.find(candidate => candidate !== product)
      if (!other) throw new Error("No other product")
      await tab(other.label).click()
      await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toContain(other.origin)
      await tab(product.label).click()
      await online(app, product, true)
      await window.getByRole("button", { name: "Reload", exact: true }).click()
      await expect(window.getByRole("heading", { name: `Couldn’t load ${product.label}` })).toBeHidden()
      await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url, { timeout: 30_000 }).toBe(address)
      await site.waitForTimeout(3000)
      await look(product, `29-reloaded-${product.id}`)
    }
    await connected(3)
  })

  const accounts = await Promise.all(LIVE_PRODUCTS.map(product => accountOf(app, product)))
  await test.step("#14 a restart keeps every sign-in and its own account", async () => {
    expect(accounts.every(names => names.length > 0)).toBe(true)
    await restart()
    await connected(3)
    for (const [index, product] of LIVE_PRODUCTS.entries()) {
      await tab(product.label).click()
      await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toBe(product.home)
      expect(JSON.stringify(await accountOf(app, product)) === JSON.stringify(accounts[index])).toBe(true)
      await (await siteOf(app, product)).waitForTimeout(3000)
      await look(product, `14-restored-${product.id}`)
    }
    // The agent's access survived too, without any browser.
    await window.getByRole("button", { name: "Settings" }).click()
    for (const product of WITH_AGENTS) await expect(row(window, product.id)).toContainText(/Ready.*Test/, { timeout: 30_000 })
  })

  await test.step("#14 an ended session offers Sign in while the others stay", async () => {
    // Signing out of the live site would end the account's other sessions too, so only this copy of the session goes.
    await app.evaluate(({ session }, id) => session.fromPartition(`persist:${id}`).clearStorageData({ storages: ["cookies"] }), FUSEKI.id)
    await restart()
    await connected(2)
    await tab("Fuseki").click()
    await expect(window.getByRole("heading", { name: "Your Fuseki session ended." })).toBeVisible()
    await picture(browser, app, window, undefined, "14-session-ended")
    await window.getByRole("button", { name: "Sign in to Fuseki" }).click()
    const site = await siteOf(app, FUSEKI)
    await site.locator("#username").waitFor()
    await signInWith(FUSEKI, site)
    await connected(3)
  })

  await test.step("#14 a removed account loses its page and session, and the next sign-in starts with the form", async () => {
    const membership = await removeMember(app, MENTAT)
    await tab("Mentat").click()
    await expect(window.getByText("Access denied. Your account no longer has access to Mentat.")).toBeVisible({ timeout: 30_000 })
    await connected(2)
    expect((await views(app)).filter(({ url }) => url.startsWith(MENTAT.origin))).toEqual([])
    await picture(browser, app, window, undefined, "14-access-denied")
    await window.getByRole("button", { name: "Sign in to Mentat" }).click()
    const site = await siteOf(app, MENTAT)
    await site.locator("#username").waitFor()
    await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toContain(MENTAT.identity.path)
    await picture(browser, app, window, site, "14-sign-in-after-denied")
    // The site admits this account, and Workbench still waits for the membership's answer.
    await signInWith(MENTAT, site)
    await expect(window.getByText("Access denied. Your account no longer has access to Mentat.")).toBeVisible({ timeout: 45_000 })
    await connected(2)
    membership.close()
  })
  expect((await writes()).filter(write => !SIGN_IN.test(write))).toEqual([])
  await browser.close()
})
