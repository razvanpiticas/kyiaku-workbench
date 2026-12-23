import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { ElectronApplication, Page } from "@playwright/test"

import { OTHER_MEMBER } from "../fixtures/product-realm.ts"
import { openSite } from "./agent-session.ts"
import { expect, openSettings, productRow, recordBrowser, resize, siteOf, slotOf, test, views } from "./workbench.ts"

const CONNECTED = ".status .connected"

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
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 0 of 3 sites")
  const tabs = window.getByRole("group", { name: "Products" }).getByRole("button")
  const tab = (label: string) => window.getByRole("button", { name: label, exact: true })
  const onScreen = async () => (await views(app)).find(({ visible }) => visible)?.url
  await expect(tabs).toHaveText(["Mentat", "Fuseki", "Benevox"])
  await expect(tabs).toHaveClass(["out", "out", "out"])
  await expect(tab("Mentat")).toHaveAttribute("aria-pressed", "true")
  await expect(tab("Mentat")).toHaveAccessibleDescription("Not signed in to Mentat")
  await expect.poll(onScreen).toBe("https://mentat.business/")
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
  await window.screenshot({ path: "artifacts/screens/realm-signed-out.png" })
  // A tab that nobody looked at loads nothing.
  expect(products.benevox.calls).toEqual([])
  await tab("Benevox").click()
  await expect.poll(onScreen).toBe("https://benevox.dev/")
  await tab("Mentat").click()
  await expect.poll(onScreen).toBe("https://mentat.business/")
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 0 of 3 sites")

  await press(siteOf(app, products.mentat), "#signIn")
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Sign in")
  await expect(tab("Mentat")).toHaveClass("out")

  // The provider that refuses an embedded page leaves the browser as the way on, and nothing pretends it signs this tab in.
  await press(siteOf(app, products.mentat), "#google")
  await expect(window.locator(".notice")).toContainText("Google can’t open here. Sign in with your email and password, or continue in your browser. This tab stays signed out then.")
  await window.screenshot({ path: "artifacts/screens/realm-browser-fallback.png" })
  await window.getByRole("button", { name: "Continue in browser" }).click()
  await expect.poll(opened).toEqual(["https://mentat.business/dashboard"])
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 0 of 3 sites")

  await press(siteOf(app, products.mentat), "#continue")
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 1 of 3 sites")
  await expect(window.locator(".notice")).toBeHidden()
  await expect(tabs).toHaveClass(["", "out", "out"])
  await expect(tab("Mentat")).toHaveAccessibleDescription("Mentat")
  await window.screenshot({ path: "artifacts/screens/realm-signed-in.png" })
  // The sites know Workbench by this name alone, and end its sign-in after 30 days instead of eight hours.
  const names = [await siteOf(app, products.mentat)?.evaluate(() => navigator.userAgent), await app.evaluate(({ session }) => session.fromPartition("persist:mentat").getUserAgent())]
  for (const name of names) expect(name).toMatch(/\bworkbench\S*\/\d/i)

  // An account without an organisation sees the product's own explanation and doesn't count.
  products.benevox.member = "noOrganisation"
  await tab("Benevox").click()
  await press(siteOf(app, products.benevox), "#signIn")
  await expect.poll(() => siteOf(app, products.benevox)?.getByRole("heading").textContent()).toBe("Create your organisation")
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 1 of 3 sites")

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
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 0 of 3 sites")
  products.mentat.member = "member"
  await press(siteOf(app, products.mentat), "#signIn")
  await expect(tab("Mentat")).not.toHaveClass("out")

  await openSettings(window)
  await expect(productRow(window, "mentat")).toHaveText("Mentatmember@example.testSigned inOpen")
  for (const product of ["fuseki", "benevox"]) await expect(productRow(window, product)).toContainText("Signed outSign in")
})

test("#12 the keyboard goes into a site's page after its tabs, and F6 brings it back", async ({ products, start }) => {
  const { app, window } = await start()
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toBe("https://mentat.business/")
  // Which page has the keyboard: the window's own, or the site's address.
  const focused = () => app.evaluate(({ BrowserWindow, webContents }) => {
    const contents = webContents.getFocusedWebContents()
    return contents === BrowserWindow.getAllWindows()[0]?.webContents ? "window" : contents?.getURL()
  })
  const page = window.getByRole("group", { name: "Mentat page" })

  await window.getByRole("button", { name: "Reload website" }).focus()
  await window.keyboard.press("Tab")
  await expect(page).toBeFocused()
  await expect.poll(focused).toBe("https://mentat.business/")
  // The site's own keys go to the site, as a member signs in there.
  await keyInSite(app, "Tab")
  await expect.poll(() => siteOf(app, products.mentat)?.evaluate(() => document.activeElement?.id)).toBe("signIn")
  await keyInSite(app, "Enter")
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Sign in")

  await keyInSite(app, "F6")
  await expect.poll(focused).toBe("window")
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toBeFocused()
  await window.getByRole("button", { name: "Reload website" }).focus()
  await window.keyboard.press("Tab")
  await expect.poll(focused).not.toBe("window")
})

/** Presses a key the way the system hands it to the site's page. */
async function keyInSite(app: ElectronApplication, keyCode: string): Promise<void> {
  await app.evaluate(({ BrowserWindow, webContents }, key) => {
    const site = webContents.getAllWebContents().find(contents => contents !== BrowserWindow.getAllWindows()[0]?.webContents)
    for (const type of ["keyDown", "char", "keyUp"] as const) {
      if (type === "char" && key !== "Enter") continue
      site?.sendInputEvent({ type, keyCode: type === "char" ? "\r" : key })
    }
  }, keyCode)
}

test("#13 Settings says who is signed in on each product's tab, whichever agent is selected, and leads to that tab", async ({ products, start }) => {
  products.mentat.member = "member"
  const { app, window } = await start()
  await products.serve(app, "mentat", "fuseki", "benevox")
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 1 of 3 sites")
  const tab = (label: string) => window.getByRole("button", { name: label, exact: true })
  const rows = () => window.locator("[data-product]").allTextContents()
  const before = ["Mentatmember@example.testSigned inOpen", "FusekiSigned outSign in", "BenevoxSigned outSign in"]
  await openSettings(window)
  for (const agent of ["Codex", "Claude Code"]) {
    await window.getByRole("radio", { name: agent }).click()
    await expect.poll(rows).toEqual(before)
  }
  await expect(window.getByRole("region", { name: "Products" }).getByRole("button", { name: "Connect" })).toHaveCount(0)
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await resize(app, window, width, height)
    await productRow(window, "benevox").scrollIntoViewIfNeeded()
    await window.screenshot({ path: `artifacts/screens/settings-products-${width}.png` })
  }
  await resize(app, window, 1440, 900)

  // The button opens the site's own sign-in, past the landing page.
  await window.getByRole("button", { name: "Sign in to Fuseki" }).click()
  await expect(tab("Fuseki")).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => siteOf(app, products.fuseki)?.getByRole("heading").textContent()).toBe("Sign in")
  await press(siteOf(app, products.fuseki), "#continue")
  await expect(tab("Fuseki")).not.toHaveClass("out")
  await openSettings(window)
  await expect(productRow(window, "fuseki")).toHaveText("Fusekimember@example.testSigned inOpen")
  await window.getByRole("button", { name: "Open Mentat" }).click()
  await expect(tab("Mentat")).toHaveAttribute("aria-pressed", "true")

  // The site works as another account now, and nobody loaded a page of it since.
  products.mentat.account = OTHER_MEMBER
  await openSettings(window)
  await siteOf(app, products.mentat)?.evaluate(() => fetch("/dashboard").then(() => undefined))
  await expect(productRow(window, "mentat")).toHaveText("Mentatother@example.testSigned inOpen")
})

test("#13 an access that an earlier version kept for an agent is deleted", async ({ computer, start }) => {
  const access = join(computer.data, "access")
  await mkdir(access, { recursive: true })
  await writeFile(join(access, "claude-code.default.fuseki"), "v10readable")
  const { window } = await start()
  await expect(window.getByRole("button", { name: "Set up later" })).toBeVisible()
  await expect.poll(() => existsSync(access)).toBe(false)
})

test("#14 a restart keeps valid sign-ins, and an expired or revoked one leaves the landing page in its tab", async ({ computer, products, start }) => {
  const kept = async () => (await computer.settings() as { products: string[] }).products
  for (const realm of [products.mentat, products.fuseki, products.benevox]) realm.member = "member"
  const first = await start()
  await products.serve(first.app, "mentat", "fuseki", "benevox")
  await first.window.getByRole("button", { name: "Set up later" }).click()
  for (const product of ["mentat", "fuseki", "benevox"] as const) await openSite(products, first.app, first.window, product)
  await expect(first.window.locator(CONNECTED)).toHaveText("Signed in to 3 of 3 sites")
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
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 0 of 3 sites")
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
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 1 of 3 sites")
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
  expect(await cookies(app, "fuseki")).toContain("site-session")

  // A session that came back all the same is neither shown nor counted before the product answered.
  products.server.silent = /tenancy\/me/
  await press(siteOf(app, products.mentat), "#signIn")
  await expect.poll(async () => (await views(app))[0]?.url).toBe("https://mentat.business/dashboard")
  await expect(window.getByText("Loading Mentat…")).toBeVisible()
  await window.waitForTimeout(1000)
  expect(await shown()).toEqual([])
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 0 of 3 sites")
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
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 1 of 3 sites")
  await expect.poll(kept).toEqual(["mentat"])
})

test("#14 an organisation the membership service can't name isn't a refusal", async ({ products, start }) => {
  products.mentat.member = "unknownOrganisation"
  const first = await start()
  await products.serve(first.app, "mentat")
  await first.window.getByRole("button", { name: "Set up later" }).click()
  await first.window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect(first.window.locator(CONNECTED)).toHaveText("Signed in to 1 of 3 sites")
  const asked = () => products.mentat.calls.filter(({ url }) => url.endsWith("/tenancy/me")).length
  const before = asked()
  await first.window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect.poll(asked).toBeGreaterThan(before)
  await first.window.waitForTimeout(500)
  await expect(first.window.locator(CONNECTED)).toHaveText("Signed in to 1 of 3 sites")
  expect((await views(first.app)).map(({ visible }) => visible)).toEqual([true])
})

test("#14 a sign-in that can't be remembered says so until it can", async ({ computer, products, start }) => {
  products.mentat.member = "member"
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 0 of 3 sites")
  const unlockSettings = await computer.lockSettings()
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect(window.locator(CONNECTED)).toHaveText("Signed in to 1 of 3 sites")
  const alert = window.getByRole("region", { name: "Website" }).getByRole("alert")
  await expect(alert).toContainText("Workbench couldn't save where you are signed in, so a tab may stay gray after a restart until you choose it.")
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
  await window.screenshot({ path: "artifacts/screens/realm-not-saved.png" })

  await unlockSettings()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect(alert).toHaveCount(0)
  expect(await computer.settings()).toMatchObject({ products: ["mentat"] })
})
