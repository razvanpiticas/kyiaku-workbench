import { mkdir, readdir, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { join } from "node:path"

import type { ElectronApplication, Page } from "@playwright/test"

import { answerFromBrowser, openSettings } from "./access.ts"
import { AGENTS, connectAgent, dataOf, openSite } from "./agent-session.ts"
import { expect, expectToFit, hasKeyring, hasLockedKeyring, pressTwice, recordBrowser, resize, row, siteOf, slotOf, test, views } from "./workbench.ts"

const CONNECTED = ".status .connected"
const [PROJECT, ENTRY] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]

/** Presses a control of a site. Playwright itself would wait for a navigation that Workbench refused. */
async function press(site: Page | undefined, selector: string): Promise<void> {
  await site?.evaluate(target => document.querySelector<HTMLElement>(target)?.click(), selector)
}

/** Names of the cookies one product's site keeps on this computer. */
function cookies(app: ElectronApplication, product: string): Promise<string[]> {
  return app.evaluate(async ({ session }, id) => (await session.fromPartition(`persist:${id}`).cookies.get({})).map(({ name }) => name), product)
}

test("#12 every product has its tab from the start, gray until the member signs in from its landing page", async ({ products, start }) => {
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  await products.serve(app, "mentat", "benevox")
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.locator(CONNECTED)).toHaveText("No products connected")
  const tabs = window.getByRole("group", { name: "Products" }).getByRole("button")
  const tab = (label: string) => window.getByRole("button", { name: label, exact: true })
  const onScreen = async () => (await views(app)).find(({ visible }) => visible)?.url
  await expect(tabs).toHaveText(["Mentat", "Fuseki", "Benevox"])
  await expect(tabs).toHaveClass(["out", "out", "out"])
  await expect(tab("Mentat")).toHaveAttribute("aria-pressed", "true")
  await expect(tab("Mentat")).toHaveAccessibleDescription("Not signed in to Mentat")
  await expect.poll(onScreen).toBe("https://mentat.business/")
  await expect.poll(async () => (await views(app))[0]?.bounds).toEqual(await slotOf(window))
  await window.screenshot({ path: "artifacts/screens/realm-signed-out.png" })
  // A tab that nobody looked at loads nothing.
  expect(products.benevox.calls).toEqual([])
  await tab("Benevox").click()
  await expect.poll(onScreen).toBe("https://benevox.dev/")
  await tab("Mentat").click()
  await expect.poll(onScreen).toBe("https://mentat.business/")
  await expect(window.locator(CONNECTED)).toHaveText("No products connected")

  await press(siteOf(app, products.mentat), "#signIn")
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Sign in")
  await expect(tab("Mentat")).toHaveClass("out")

  // The provider that refuses an embedded page leaves the browser as the way on, and nothing pretends it signs this tab in.
  await press(siteOf(app, products.mentat), "#google")
  await expect(window.locator(".notice")).toContainText("Google can’t open here. Sign in with your email and password, or continue in your browser. This tab stays signed out then.")
  await window.screenshot({ path: "artifacts/screens/realm-browser-fallback.png" })
  await window.getByRole("button", { name: "Continue in browser" }).click()
  await expect.poll(opened).toEqual(["https://mentat.business/dashboard"])
  await expect(window.locator(CONNECTED)).toHaveText("No products connected")

  await press(siteOf(app, products.mentat), "#continue")
  await expect(window.locator(CONNECTED)).toHaveText("1 product connected")
  await expect(window.locator(".notice")).toBeHidden()
  await expect(tabs).toHaveClass(["", "out", "out"])
  await expect(tab("Mentat")).toHaveAccessibleDescription("Mentat")
  await window.screenshot({ path: "artifacts/screens/realm-signed-in.png" })

  // An account without an organisation sees the product's own explanation and doesn't count.
  products.benevox.member = "noOrganisation"
  await tab("Benevox").click()
  await press(siteOf(app, products.benevox), "#signIn")
  await expect.poll(() => siteOf(app, products.benevox)?.getByRole("heading").textContent()).toBe("Create your organisation")
  await expect(window.locator(CONNECTED)).toHaveText("1 product connected")

  await expect(tabs).toHaveClass(["", "out", "out"])

  // After signing out on the site the tab is gray again, and the public page stays.
  const asked = () => products.mentat.calls.filter(({ url }) => url.endsWith("/tenancy/me")).length
  const before = asked()
  await tab("Mentat").click()
  await expect.poll(asked).toBeGreaterThan(before)
  await expect.poll(onScreen).toBe("https://mentat.business/dashboard")
  products.mentat.member = "signedOut"
  await siteOf(app, products.mentat)?.evaluate(() => { location.href = "/" })
  await expect(tab("Mentat")).toHaveClass("out")
  await expect.poll(onScreen).toBe("https://mentat.business/")
  await expect(window.locator(CONNECTED)).toHaveText("No products connected")
  products.mentat.member = "member"
  await press(siteOf(app, products.mentat), "#signIn")
  await expect(tab("Mentat")).not.toHaveClass("out")

  // The site's sign-in gave no agent anything.
  expect(products.mentat.calls.filter(({ url }) => url.startsWith("https://mcp."))).toEqual([])
  await openSettings(window)
  await expect(row(window, "mentat")).toContainText(/Disconnected.*Connect/)
  await expect(row(window, "fuseki").getByRole("button", { name: "Sign in to Fuseki" })).toBeVisible()
  await expect(row(window, "benevox")).toHaveCount(0)
})

test("#13 one agent gets its own access to one product, and keeps it after a restart", async ({ products, start }) => {
  test.skip(!hasKeyring, "An agent gets no access without a keyring")
  products.fuseki.member = "member"
  const first = await start()
  await products.serve(first.app, "fuseki")
  await products.serveAgents(first.app)
  const opened = await recordBrowser(first.app)
  await first.window.getByRole("button", { name: "Set up later" }).click()
  await openSettings(first.window)
  await row(first.window, "fuseki").getByRole("button", { name: "Sign in to Fuseki" }).click()
  await expect(first.window.locator(CONNECTED)).toHaveText("1 product connected")

  await openSettings(first.window)
  const fuseki = row(first.window, "fuseki")
  await fuseki.getByRole("button", { name: "Connect" }).click()
  await expect(fuseki).toContainText(/Connecting….*Cancel/)
  await expect.poll(opened).toHaveLength(1)
  const page = (await opened())[0] ?? ""
  expect(await answerFromBrowser(page, { code: "code", state: "guessed" })).toBe(404)
  await expect(fuseki).toContainText("Connecting…")
  expect(await answerFromBrowser(page)).toBe(200)
  await expect(fuseki).toContainText(/agent@example\.test.*Ready.*Test/)
  await first.window.screenshot({ path: "artifacts/screens/realm-access-ready.png" })

  // The other agent has nothing of it.
  await first.window.getByRole("radio", { name: "Codex" }).click()
  await expect(first.window.getByRole("heading", { name: "Products for Codex" })).toBeVisible()
  await expect(fuseki).toContainText(/Disconnected.*Connect/)
  await first.app.close()

  const second = await start()
  await products.serve(second.app, "fuseki")
  await products.serveAgents(second.app)
  await openSettings(second.window)
  await second.window.getByRole("radio", { name: "Claude Code" }).click()
  await expect(row(second.window, "fuseki")).toContainText(/agent@example\.test.*Ready.*Test/)
  expect(new Set(products.fuseki.calls.flatMap(({ tool }) => tool ?? []))).toEqual(new Set(["server_info", "list_projects"]))
})

test("#13 a refusal, a cancelled browser and a busy port each explain themselves", async ({ products, start }) => {
  test.skip(!hasKeyring, "An agent gets no access without a keyring")
  products.mentat.member = "member"
  products.mentat.agent = "noPermission"
  const { app, window } = await start()
  await products.serve(app, "mentat")
  await products.serveAgents(app)
  const opened = await recordBrowser(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect(window.locator(CONNECTED)).toHaveText("1 product connected")
  await openSettings(window)
  const mentat = row(window, "mentat")

  await mentat.getByRole("button", { name: "Connect" }).click()
  await expect.poll(opened).toHaveLength(1)
  await mentat.getByRole("button", { name: "Cancel" }).click()
  await expect(mentat).toContainText(/Cancelled.*Connect/)

  const holder = createServer().listen(8125, "127.0.0.1")
  await mentat.getByRole("button", { name: "Connect" }).click()
  await expect(mentat).toContainText("Another program uses port 8125, which this sign-in needs. Close it, then try again.")
  holder.close()

  await mentat.getByRole("button", { name: "Retry" }).click()
  await expect.poll(opened).toHaveLength(2)
  await answerFromBrowser((await opened())[1] ?? "", { error: "access_denied" })
  await expect(mentat).toContainText("Mentat gave no access. Nothing was connected.")

  await mentat.getByRole("button", { name: "Retry" }).click()
  await expect.poll(opened).toHaveLength(3)
  await answerFromBrowser((await opened())[2] ?? "")
  await expect(mentat).toContainText(/Access denied.*Reconnect.*Mentat doesn't let agent@example\.test use its tools through an agent\./)
  await window.screenshot({ path: "artifacts/screens/realm-access-denied.png" })
  await expect(row(window, "fuseki")).toContainText("Disconnected")

  products.mentat.agent = "ready"
  await mentat.getByRole("button", { name: "Reconnect" }).click()
  await expect.poll(opened).toHaveLength(4)
  expect(new URL((await opened())[3] ?? "").searchParams.get("prompt")).toBe("login")
  await answerFromBrowser((await opened())[3] ?? "")
  await expect(mentat).toContainText(/Ready.*Test/)

  products.mentat.agent = "ended"
  await mentat.getByRole("button", { name: "Test" }).click()
  await expect(mentat).toContainText(/Disconnected.*Connect/)
})

test("#13 Workspace says which product its agent isn't connected to, and offers to connect it", async ({ computer, products, start }) => {
  test.skip(!hasKeyring, "An agent gets no access without a keyring")
  for (const { command, version } of AGENTS) await computer.install(command, { version, signedIn: true })
  const { app, window } = await start()
  await products.serveAgents(app)
  const opened = await recordBrowser(app)
  const tab = (label: string) => window.getByRole("button", { name: label, exact: true })
  const offer = window.locator(".notice", { hasText: "isn’t connected" })
  const places = () => Promise.all([slotOf(window), views(app).then(all => all.find(({ visible }) => visible)?.bounds)])
  await window.getByRole("button", { name: "Continue" }).click()
  // A product that the member isn't signed in to needs that first.
  await expect(window.locator(".status")).toContainText("Claude Code ready")
  await expect(offer).toHaveCount(0)
  for (const product of ["benevox", "fuseki", "mentat"] as const) await openSite(products, app, window, product)

  for (const [width, height] of [[1440, 900], [1586, 992], [1280, 720], [1920, 1080], [390, 844]] as const) {
    await resize(app, window, width, height)
    await expect(offer).toHaveText("Claude Code isn’t connected to Mentat.ConnectNot now")
    await expect(offer).toBeInViewport({ ratio: 1 })
    for (const name of ["Connect", "Not now"]) await expect(offer.getByRole("button", { name })).toBeInViewport({ ratio: 1 })
    expect((await offer.boundingBox())?.height).toBeLessThan(width > 390 ? 60 : 130)
    await expectToFit(window)
    // The site starts below it and loses nothing else.
    await expect(async () => {
      const [slot, site] = await places()
      expect(site).toEqual(slot)
    }).toPass()
    await window.screenshot({ path: `artifacts/screens/realm-not-connected-${width}.png` })
  }
  await resize(app, window, 1440, 900)
  await expect(window.getByText("Access denied")).toHaveCount(0)

  // Benevox has nothing for agents. Every other answer counts for one agent and one product.
  await tab("Benevox").click()
  await expect(tab("Benevox")).toHaveAttribute("aria-pressed", "true")
  await expect(offer).toHaveCount(0)
  await tab("Fuseki").click()
  await offer.getByRole("button", { name: "Not now" }).click()
  await expect(offer).toHaveCount(0)
  await tab("Mentat").click()
  await expect(offer).toContainText("Mentat")
  await tab("Fuseki").click()
  await expect(tab("Fuseki")).toHaveAttribute("aria-pressed", "true")
  await expect(offer).toHaveCount(0)
  await window.getByRole("button", { name: "Choose agent" }).click()
  await window.getByRole("button", { name: "Codex" }).click()
  await expect(offer).toContainText("Codex isn’t connected to Fuseki.")

  // The session keeps its agent, whichever one the member looks at in Settings. Connect shows the right one there.
  await openSettings(window)
  await window.getByRole("radio", { name: "Claude Code" }).click()
  await expect(window.getByRole("heading", { name: "Products for Claude Code" })).toBeVisible()
  await window.getByRole("button", { name: "Back to Workspace" }).click()
  await offer.getByRole("button", { name: "Connect" }).click()
  await expect(window.getByRole("heading", { name: "Products for Codex" })).toBeInViewport()
  await expect(row(window, "fuseki")).toContainText("Connecting…")
  await expect(row(window, "fuseki")).toBeInViewport()
  await expect.poll(opened).toHaveLength(1)
  await answerFromBrowser((await opened())[0] ?? "")
  await expect(row(window, "fuseki")).toContainText(/Ready.*Test/)
  await window.getByRole("button", { name: "Back to Workspace" }).click()
  await expect(tab("Fuseki")).toHaveAttribute("aria-pressed", "true")
  await expect(offer).toHaveCount(0)

  // A product that refuses the agent says so itself. That agent has been connected.
  products.fuseki.agent = "forbidden"
  await openSettings(window)
  await expect(row(window, "fuseki")).toContainText("Access denied")
  await window.getByRole("button", { name: "Back to Workspace" }).click()
  await expect(tab("Fuseki")).toHaveAttribute("aria-pressed", "true")
  await expect(offer).toHaveCount(0)
})

test("#5 #13 pressing Connect twice opens one browser page, and cancelling a test keeps the access", async ({ products, start }) => {
  test.skip(!hasKeyring, "An agent gets no access without a keyring")
  products.fuseki.member = "member"
  const { app, window } = await start()
  await products.serve(app, "fuseki")
  await products.serveAgents(app)
  const opened = await recordBrowser(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Fuseki", exact: true }).click()
  await expect(window.locator(CONNECTED)).toHaveText("1 product connected")
  await openSettings(window)
  const fuseki = row(window, "fuseki")
  await pressTwice(window, fuseki.getByRole("button", { name: "Connect" }))
  await expect.poll(opened).toHaveLength(1)
  await expect(fuseki).toContainText("Connecting…")
  await window.screenshot({ path: "artifacts/screens/realm-access-connecting.png" })
  await answerFromBrowser((await opened())[0] ?? "")
  await expect(fuseki).toContainText(/Ready.*Test/)

  products.server.silent = /^https:\/\/mcp\./
  await fuseki.getByRole("button", { name: "Test" }).click()
  await expect(fuseki).toContainText("Testing…")
  await expect.poll(() => products.server.unanswered).toHaveLength(1)
  products.server.silent = undefined
  await fuseki.getByRole("button", { name: "Cancel" }).click()
  await expect(fuseki).toContainText(/agent@example\.test.*Cancelled.*Test/)
  await fuseki.getByRole("button", { name: "Test" }).click()
  await expect(fuseki).toContainText(/Ready.*Test/)
  expect(await opened()).toHaveLength(1)
})

for (const { keyring, here, reason } of [
  { keyring: "without a keyring", here: !hasKeyring && !hasLockedKeyring, reason: "This computer has no keyring to protect the access. Set one up, then try again." },
  { keyring: "with a locked keyring", here: hasLockedKeyring, reason: "The keyring of this computer is locked or doesn't answer, so it can't protect the access. Unlock it, then start Workbench again." },
]) test(`#13 ${keyring} nothing is connected, and nothing readable stays`, async ({ computer, products, start }) => {
  test.skip(!here, "The container has each kind of keyring in a run of its own")
  // What an earlier version kept with the key that everyone knows.
  const access = join(computer.data, "access")
  await mkdir(access, { recursive: true })
  await writeFile(join(access, "claude-code.default.fuseki"), "v10readable")
  products.mentat.member = "member"
  const { app, window } = await start()
  await products.serve(app, "mentat")
  await products.serveAgents(app)
  const opened = await recordBrowser(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await openSettings(window)
  await row(window, "mentat").getByRole("button", { name: "Connect" }).click()
  await expect(row(window, "mentat")).toContainText(reason)
  await window.screenshot({ path: `artifacts/screens/realm-${keyring.replaceAll(" ", "-")}.png` })
  expect(await opened()).toEqual([])
  expect(await readdir(access)).toEqual([])
})

for (const { keyring, here, reason } of [
  { keyring: "without a keyring", here: !hasKeyring && !hasLockedKeyring, reason: "This computer has no keyring any more, so the agent's access can't be read. Set one up, then start Workbench again." },
  { keyring: "with a locked keyring", here: hasLockedKeyring, reason: "The keyring of this computer is locked or doesn't answer, so the agent's access can't be read. Unlock it, then start Workbench again." },
]) test(`#13 #22 ${keyring} an access from before is kept and named, and records still open`, async ({ computer, products, start }) => {
  test.skip(!here, "The container has each kind of keyring in a run of its own")
  const access = join(computer.data, "access")
  await mkdir(access, { recursive: true })
  // The mark of a key from the keyring, which nobody can ask for that key now.
  await writeFile(join(access, "claude-code.default.mentat"), "v11 from an open keyring")
  const { mentat } = products
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  mentat.records.set(ENTRY, { title: "Solo developers" })
  const { app, window } = await connectAgent({ computer, products, start }, AGENTS[0], [])
  await openSettings(window)
  await expect(row(window, "mentat")).toContainText(reason)
  await expect(row(window, "mentat")).not.toContainText("Access denied")
  await window.screenshot({ path: `artifacts/screens/realm-kept-${keyring.replaceAll(" ", "-")}.png` })

  const { sources } = dataOf<{ sources: object[] }>(await computer.ask("claude", "list_sources", {}))
  // Nobody ever connected Fuseki.
  expect(sources).toEqual([{ product: "Mentat", outcome: "failed", reason }, {
    product: "Fuseki", outcome: "notConnected",
    reason: "The member hasn't connected Claude Code to Fuseki, or that access ended. Only the member can connect it, in Workbench under Settings, Products for Claude Code.",
  }])
  // The site has the member's own sign-in, so showing a record needs no access of the agent.
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openSite(products, app, window, "mentat")
  expect(dataOf(await computer.ask("claude", "show", { webUrl: mentat.addressOf(ENTRY) }))).toMatchObject({ address: mentat.addressOf(ENTRY) })
  await expect(window.getByRole("list", { name: "Changes" })).toContainText("Solo developers")
  await window.screenshot({ path: `artifacts/screens/realm-shown-${keyring.replaceAll(" ", "-")}.png` })
  expect(await readdir(access)).toEqual(["claude-code.default.mentat"])
})

test("#14 a restart keeps valid sign-ins, and an expired or revoked one leaves the landing page in its tab", async ({ computer, products, start }) => {
  const kept = async () => (await computer.settings() as { products: string[] }).products
  for (const realm of [products.mentat, products.fuseki, products.benevox]) realm.member = "member"
  const first = await start()
  await products.serve(first.app, "mentat", "fuseki", "benevox")
  await first.window.getByRole("button", { name: "Set up later" }).click()
  for (const product of ["mentat", "fuseki", "benevox"] as const) await openSite(products, first.app, first.window, product)
  await expect(first.window.locator(CONNECTED)).toHaveText("3 products connected")
  await expect.poll(kept).toHaveLength(3)
  await first.app.close()

  products.fuseki.member = "signedOut"
  products.benevox.member = "revoked"
  const { app, window } = await start()
  // The app asks before the fakes can answer. A lost connection takes no sign-in away.
  const tab = (label: string) => window.getByRole("button", { name: label, exact: true })
  for (const label of ["Mentat", "Fuseki", "Benevox"]) {
    await tab(label).click()
    await expect(window.getByRole("heading", { name: `Couldn’t load ${label}` })).toBeVisible()
  }
  await expect(window.locator(CONNECTED)).toHaveText("No products connected")
  expect(await kept()).toHaveLength(3)
  await products.serve(app, "mentat", "fuseki", "benevox")
  const onScreen = async () => (await views(app)).find(({ visible }) => visible)?.url
  await tab("Mentat").click()
  await expect.poll(onScreen).toBe("https://mentat.business/dashboard")
  await tab("Fuseki").click()
  await expect.poll(onScreen).toBe("https://fuseki.dev/")
  await tab("Benevox").click()
  await expect(window.getByText("Access denied. Your account no longer has access to Benevox.")).toBeVisible()
  // The fake keeps no cookies, so whoever forgot them is signed out.
  products.benevox.member = "signedOut"
  await expect.poll(onScreen).toBe("https://benevox.dev/")
  await window.screenshot({ path: "artifacts/screens/realm-restored.png" })
  await expect(window.locator(CONNECTED)).toHaveText("1 product connected")
  for (const [label, colour] of [["Mentat", ""], ["Fuseki", "out"], ["Benevox", "out"]] as const) await expect(tab(label)).toHaveClass(colour)
  await expect.poll(kept).toEqual(["mentat"])

  await tab("Fuseki").click()
  await press(siteOf(app, products.fuseki), "#signIn")
  await expect.poll(() => siteOf(app, products.fuseki)?.getByRole("heading").textContent()).toBe("Sign in")
})

test("#14 a removed account's old session shows nothing, and the next sign-in starts with the form", async ({ computer, products, start }) => {
  const { app, window } = await start()
  await products.serve(app, "mentat", "fuseki")
  const kept = async () => (await computer.settings() as { products: string[] }).products
  const tab = window.getByRole("button", { name: "Mentat", exact: true })
  const denied = window.getByText("Access denied. Your account no longer has access to Mentat.")
  const shown = async () => (await views(app)).filter(({ visible }) => visible).map(({ url }) => url)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await app.evaluate(async ({ session }) => {
    for (const [id, url] of [["mentat", "https://mentat.business"], ["mentat", "https://keycloak.quantarcane.io"], ["fuseki", "https://fuseki.dev"]] as const) {
      await session.fromPartition(`persist:${id}`).cookies.set({ url, name: "site-session", value: "old" })
    }
  })

  // The site itself still opens its pages for this account.
  products.mentat.member = "revoked"
  await tab.click()
  await expect(denied).toBeVisible()
  await expect.poll(shown).toEqual(["https://mentat.business/"])
  await expect(tab).toHaveClass("out")
  await expect.poll(kept).toEqual([])
  expect(await cookies(app, "mentat")).toEqual([])
  expect(await cookies(app, "fuseki")).toEqual(["site-session"])

  // A session that came back all the same is neither shown nor counted before the product answered.
  products.server.silent = /tenancy\/me/
  await press(siteOf(app, products.mentat), "#signIn")
  await expect.poll(async () => (await views(app))[0]?.url).toBe("https://mentat.business/dashboard")
  await expect(window.getByText("Loading Mentat…")).toBeVisible()
  await window.waitForTimeout(1000)
  expect(await shown()).toEqual([])
  await expect(window.locator(CONNECTED)).toHaveText("No products connected")
  expect(await kept()).toEqual([])

  // No answer is no permission either.
  products.mentat.broken = /tenancy\/me/
  products.server.silent = undefined
  await window.getByRole("button", { name: "Reload website" }).click()
  await expect(window.getByRole("heading", { name: "Couldn’t load Mentat" })).toBeVisible()
  expect(await views(app)).toEqual([])
  products.mentat.broken = undefined
  await window.getByRole("button", { name: "Reload", exact: true }).click()
  await expect(denied).toBeVisible()
  expect(await kept()).toEqual([])

  // Without its cookies the site asks who is there.
  products.mentat.member = "signedOut"
  await expect.poll(shown).toEqual(["https://mentat.business/"])
  await press(siteOf(app, products.mentat), "#signIn")
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Sign in")
  await expect(denied).toHaveCount(0)
  await press(siteOf(app, products.mentat), "#continue")
  await expect(window.locator(CONNECTED)).toHaveText("1 product connected")
  await expect.poll(kept).toEqual(["mentat"])
})

test("#14 an organisation the membership service can't name isn't a refusal", async ({ products, start }) => {
  products.mentat.member = "unknownOrganisation"
  const first = await start()
  await products.serve(first.app, "mentat")
  await first.window.getByRole("button", { name: "Set up later" }).click()
  await first.window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect(first.window.locator(CONNECTED)).toHaveText("1 product connected")
  const asked = () => products.mentat.calls.filter(({ url }) => url.endsWith("/tenancy/me")).length
  const before = asked()
  await first.window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect.poll(asked).toBeGreaterThan(before)
  await first.window.waitForTimeout(500)
  await expect(first.window.locator(CONNECTED)).toHaveText("1 product connected")
  expect((await views(first.app)).map(({ visible }) => visible)).toEqual([true])
})

test("#14 a sign-in that can't be remembered says so until it can", async ({ computer, products, start }) => {
  products.mentat.member = "member"
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.locator(CONNECTED)).toHaveText("No products connected")
  const unlockSettings = await computer.lockSettings()
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect(window.locator(CONNECTED)).toHaveText("1 product connected")
  const alert = window.getByRole("region", { name: "Website" }).getByRole("alert")
  await expect(alert).toContainText("Workbench couldn't save where you are signed in, so a tab may stay gray after a restart until you choose it.")
  await expect.poll(async () => (await views(app))[0]?.bounds).toEqual(await slotOf(window))
  await window.screenshot({ path: "artifacts/screens/realm-not-saved.png" })

  await unlockSettings()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect(alert).toHaveCount(0)
  expect(await computer.settings()).toMatchObject({ products: ["mentat"] })
})
