import type { ElectronApplication, Page } from "@playwright/test"

import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { expect, screen, siteOf, slotOf, test, views, type Products } from "./workbench.ts"

/** Small controls like the ones the sites have. Each writes its result into the page or the address. */
const CONTROLS = `<h1>Videos</h1>
  <input aria-label="Search" oninput="history.pushState(null, '', '?q=' + value); out.textContent = 'matches ' + value">
  <button onclick="document.documentElement.dataset.theme = 'light'">Light</button>
  <button onclick="document.getElementById('form').hidden = false">New video</button>
  <form id="form" hidden onsubmit="event.preventDefault(); out.textContent = title.value ? 'sent' : 'Title is required'"><input id="title"><button>Create</button></form>
  <a href="/dashboard/studio/videos/1">Details</a><p id="out"></p>
  <script>addEventListener("keydown", event => { if (event.key === "Escape") out.textContent = "site saw Escape" })</script>`

async function openVideos(products: Products, app: ElectronApplication, window: Page, session = false): Promise<Page> {
  products.benevox.member = "member"
  products.benevox.page = CONTROLS
  await products.serve(app, "benevox")
  await window.getByRole("button", { name: session ? "Continue" : "Set up later" }).click()
  await window.getByRole("button", { name: "Sign in to Benevox" }).click()
  await expect(window.locator(".status .connected")).toHaveText("1 product connected")
  const site = siteOf(app, products.benevox)
  if (!site) throw new Error("Benevox has no view")
  return site
}

const resize = (app: ElectronApplication, width: number, height: number) =>
  app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height), { width, height })
const fullscreen = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFullScreen())
const pressInSite = (app: ElectronApplication, keyCode: string) => app.evaluate(({ webContents }, key) => {
  const site = webContents.getAllWebContents().find(contents => contents.getURL().startsWith("https://benevox.dev"))
  site?.focus()
  site?.sendInputEvent({ type: "keyDown", keyCode: key })
  site?.sendInputEvent({ type: "keyUp", keyCode: key })
}, keyCode)

test("#19 the site opens at the right of the console, which names the agent, its state and the connected products", async ({ products, start }) => {
  const { app, window } = await start()
  await openVideos(products, app, window)
  // The width the approved design gives the console, from clamp(436px, 36vw, 740px).
  for (const [width, height, left] of [[1440, 900, 518.4], [1586, 992, 570.96], [1280, 720, 460.8], [1920, 1080, 691.2], [1000, 700, 400], [390, 844, 183.3]] as const) {
    await resize(app, width, height)
    // A scaled display can round the smallest window up by a pixel or two.
    await expect.poll(async () => Math.abs(await window.evaluate(() => innerWidth) - width)).toBeLessThanOrEqual(2)
    const console = await window.getByRole("region", { name: "Console" }).boundingBox()
    expect(console?.x).toBe(0)
    expect(Math.abs((console?.width ?? 0) - left)).toBeLessThan(1.5)
    const slot = await slotOf(window)
    expect(slot.x).toBe(Math.round(console?.width ?? 0))
    expect([slot.x + slot.width, slot.y + slot.height]).toEqual(await window.evaluate(() => [innerWidth, innerHeight]))
    await expect.poll(async () => (await views(app))[0]?.bounds).toEqual(slot)
    await window.screenshot({ path: `artifacts/screens/layout-${width}.png` })
  }
  await resize(app, 1440, 900)
  await expect(window.locator(".left .tools")).toContainText("No agent")
  await expect(window.locator(".status")).toHaveText("No agent running1 product connected")
  await window.getByRole("button", { name: "Settings" }).click()
  await window.getByRole("radio", { name: "Codex" }).click()
  await window.getByRole("button", { name: "Back to Workspace" }).click()
  await expect(window.locator(".left .tools")).toContainText("Codex")
})

test("#20 text size, full screen and window size change the console only, and one Escape does one thing", async ({ computer, products, start }) => {
  const { app, window } = await start()
  const site = await openVideos(products, app, window)
  await site.getByRole("button", { name: "Light" }).click()
  await site.getByLabel("Search").fill("launch")
  const siteState = () => site.evaluate(() => [location.href, document.documentElement.dataset["theme"], devicePixelRatio, document.getElementById("out")?.textContent])
  const before = await siteState()
  const textSize = () => window.locator(".console p").evaluate(element => parseFloat(getComputedStyle(element).fontSize))
  const standard = await textSize()

  const options = window.getByRole("button", { name: "Console options" })
  await options.click()
  await window.screenshot({ path: "artifacts/screens/layout-console-options.png" })
  await window.getByRole("button", { name: "Larger terminal text" }).click()
  await expect.poll(textSize).toBeCloseTo(standard * 1.2, 2)
  await expect(options).toHaveAttribute("aria-expanded", "false")
  await expect.poll(async () => (await computer.settings() as { large: boolean }).large).toBe(true)
  await window.screenshot({ path: "artifacts/screens/layout-larger.png" })

  // Escape closes the menu first and leaves full screen with the next press.
  await window.getByRole("button", { name: "Full screen", exact: true }).click()
  await expect.poll(() => fullscreen(app)).toBe(true)
  await expect(window.getByRole("button", { name: "Exit full screen" })).toBeVisible()
  await expect.poll(async () => (await views(app))[0]?.bounds).toEqual(await slotOf(window))
  await options.click()
  await expect(window.getByRole("button", { name: "Standard terminal text" })).toBeVisible()
  await window.keyboard.press("Escape")
  await expect(window.getByRole("button", { name: "Standard terminal text" })).toBeHidden()
  await expect(options).toBeFocused()
  expect(await fullscreen(app)).toBe(true)
  await window.keyboard.press("Escape")
  await expect.poll(() => fullscreen(app)).toBe(false)

  // The same key works while the site has the keyboard, and only then stays hidden from the site.
  await window.getByRole("button", { name: "Full screen", exact: true }).click()
  await expect.poll(() => fullscreen(app)).toBe(true)
  await pressInSite(app, "Escape")
  await expect.poll(() => fullscreen(app)).toBe(false)
  expect(await siteState()).toEqual(before)
  await pressInSite(app, "Escape")
  await expect(site.locator("#out")).toHaveText("site saw Escape")

  // A click into the site closes an open menu.
  await options.click()
  await expect(options).toHaveAttribute("aria-expanded", "true")
  // Playwright keeps its pages focused, so the event that a real click into the site causes is sent by hand.
  await window.evaluate(() => dispatchEvent(new Event("blur")))
  await expect(options).toHaveAttribute("aria-expanded", "false")

  await resize(app, 700, 800)
  await expect.poll(async () => (await views(app))[0]?.bounds).toEqual(await slotOf(window))
  const [left, right] = [await window.getByRole("region", { name: "Console" }).boundingBox(), await window.getByRole("region", { name: "Website" }).boundingBox()]
  expect(left?.x).toBe(0)
  expect(right?.x).toBe(left?.width)
  expect((await siteState()).slice(0, 3)).toEqual(before.slice(0, 3))
  for (const word of ["Replay", "Sample", "Offline mock"]) await expect(window.getByText(word)).toHaveCount(0)
})

test("#19 a running agent keeps its terminal while the member works on a site, switches tabs and reloads", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start()
  const site = await openVideos(products, app, window, true)
  const terminal = screen(window, "Claude Code terminal")
  await expect(terminal).toContainText("> ")
  await expect(window.locator(".status")).toHaveText("Claude Code ready1 product connected")
  await expect(window.locator(".left .tools")).toContainText("Claude Code")
  const pid = await computer.session("claude")
  await window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox").focus()
  // The program prints while the member uses the site, and the site stays as the member left it.
  await window.keyboard.type("flood 3000\r")
  await site.getByRole("button", { name: "Light" }).click()
  await site.getByLabel("Search").fill("launch")
  await expect(terminal).toContainText("line 2999", { timeout: 20_000 })
  await expect(site.locator("#out")).toHaveText("matches launch")
  products.fuseki.member = "member"
  await products.serve(app, "fuseki")
  await window.getByRole("button", { name: "Sign in to another product" }).click()
  await window.getByRole("button", { name: "Sign in to Fuseki" }).click()
  await expect(window.locator(".status .connected")).toHaveText("2 products connected")
  await window.getByRole("button", { name: "Benevox", exact: true }).click()
  await window.getByRole("button", { name: "Reload website" }).click()
  await window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox").focus()
  await window.keyboard.type("hello\r")
  await expect(terminal).toContainText("you said hello")
  expect(await computer.session("claude")).toBe(pid)
  await window.screenshot({ path: "artifacts/screens/layout-session.png" })
})

test("#20 Escape reaches the agent, leaves full screen first, and larger text keeps the terminal whole", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start()
  await openVideos(products, app, window, true)
  const region = window.getByRole("region", { name: "Claude Code terminal" })
  const terminal = screen(window, "Claude Code terminal")
  await expect(terminal).toContainText("> ")
  const keys = async () => (await terminal.innerText()).match(/you pressed Escape/g)?.length ?? 0
  await region.getByRole("textbox").focus()
  await window.keyboard.press("Escape")
  await expect.poll(keys).toBe(1)

  await window.getByRole("button", { name: "Full screen", exact: true }).click()
  await expect.poll(() => fullscreen(app)).toBe(true)
  await expect(window.getByRole("button", { name: "Exit full screen" })).toBeVisible()
  await region.getByRole("textbox").focus()
  await window.keyboard.press("Escape")
  await expect.poll(() => fullscreen(app)).toBe(false)
  await expect(window.getByRole("button", { name: "Full screen", exact: true })).toBeVisible()
  expect(await keys()).toBe(1)
  await window.keyboard.press("Escape")
  await expect.poll(keys).toBe(2)

  const columns = async () => {
    await region.getByRole("textbox").focus()
    await window.keyboard.type("columns\r")
    await expect(terminal).toContainText(/columns \d+\s*>\s*$/)
    return Number(/columns (\d+)\s*>\s*$/.exec(await terminal.innerText())?.[1])
  }
  const standard = await columns()
  const pid = await computer.session("claude")
  await window.getByRole("button", { name: "Console options" }).click()
  await window.getByRole("button", { name: "Larger terminal text" }).click()
  await expect.poll(columns).toBeLessThan(standard * 0.9)
  expect(await computer.session("claude")).toBe(pid)
  expect(await terminal.evaluate(rows => [...rows.querySelectorAll("span")].every(text =>
    text.getBoundingClientRect().right <= rows.getBoundingClientRect().right + 1))).toBe(true)
  await window.screenshot({ path: "artifacts/screens/layout-session-larger.png" })
})

test("#21 the site's own controls work while the console stays available", async ({ products, start }) => {
  const { app, window } = await start()
  const site = await openVideos(products, app, window)
  await site.getByLabel("Search").pressSequentially("a")
  await expect(site.locator("#out")).toHaveText("matches a")
  expect(site.url()).toBe("https://benevox.dev/dashboard?q=a")
  await site.getByRole("button", { name: "New video" }).click()
  await site.getByRole("button", { name: "Create" }).click()
  await expect(site.locator("#out")).toHaveText("Title is required")
  await site.getByRole("link", { name: "Details" }).click()
  await expect.poll(() => site.url()).toBe("https://benevox.dev/dashboard/studio/videos/1")
  await expect(window.getByRole("button", { name: "Agents and tools" })).toBeEnabled()
  await expect(window.locator(".status .connected")).toHaveText("1 product connected")
})

test("#20 a text size that can't be saved says so, and works once it can be", async ({ computer, start }) => {
  const { window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.getByRole("heading", { name: "Choose an agent" })).toBeVisible()
  const unlockSettings = await computer.lockSettings()
  const enlarge = async () => {
    await window.getByRole("button", { name: "Console options" }).click()
    await window.getByRole("button", { name: "Larger terminal text" }).click()
  }
  await enlarge()
  const alert = window.getByRole("region", { name: "Console" }).getByRole("alert")
  await expect(alert).toContainText("Your choice couldn't be saved.")
  await expect(window.locator("#workbench")).not.toHaveClass("larger")
  await window.screenshot({ path: "artifacts/screens/layout-not-saved.png" })

  await unlockSettings()
  await enlarge()
  await expect(window.locator("#workbench")).toHaveClass("larger")
  await expect(alert).toHaveCount(0)
})
