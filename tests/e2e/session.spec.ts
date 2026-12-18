import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { CODEX_VERSION } from "../fixtures/publishers.ts"
import { closeWindow, DESKTOP, expect, leave, recordBrowser, row, serveProduct, test } from "./workbench.ts"

const PAGE = "<!doctype html><title>Product</title><h1>Product page</h1><a href='https://elsewhere.test/'>Elsewhere</a>"

test("#11 setup can wait: Workspace offers the products, no agent starts and progress is kept", async ({ computer, start }) => {
  await computer.install("claude", { version: "2.1.352", signedIn: true })
  const first = await start()
  await expect(row(first.window, "claude-code")).toContainText(/member@example\.test.*Ready/)
  await first.window.getByRole("button", { name: "Set up later" }).click()

  await expect(first.window.getByRole("heading", { name: "Sign in to a product to get started." })).toBeVisible()
  for (const product of ["Mentat", "Fuseki", "Benevox"]) {
    await expect(first.window.getByRole("button", { name: `Sign in to ${product}` })).toBeVisible()
  }
  await expect(first.window.getByRole("heading", { name: "Choose an agent" })).toBeVisible()
  await expect(first.window.getByText("No agent running")).toBeVisible()
  expect(await computer.settings()).toMatchObject({ setup: "deferred" })
  await first.window.screenshot({ path: "artifacts/screens/workspace-deferred.png" })
  await first.app.close()

  const second = await start()
  await expect(second.window.getByRole("heading", { name: "Choose an agent" })).toBeVisible()
  await second.window.getByRole("button", { name: "Agents and tools" }).click()
  await expect(row(second.window, "claude-code")).toContainText(/2\.1\.352.*Ready/)
  await second.window.getByRole("button", { name: "Back to Workspace" }).click()
  await expect(second.window.getByRole("heading", { name: "Choose an agent" })).toBeVisible()
  // Only read-only checks ever ran.
  expect(new Set(await computer.calls("claude"))).toEqual(new Set([
    "claude --version", "claude auth status --json", "claude plugin list --json", "claude mcp get treg",
  ]))
})

test("leaving before the page is there ends quietly", async ({ start }) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await leave((await start()).app)
  }
})

test("opening Workbench again while it still stops brings it back once", async ({ computer, start }) => {
  // Codex never confirms the cancelled sign-in, so stopping takes a moment.
  await computer.install("codex", { version: CODEX_VERSION, ignores: ["account/login/cancel"] })
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  await row(window, "codex").getByRole("button", { name: "Sign in" }).click()
  await expect.poll(opened).toHaveLength(1)

  // A copy that Electron starts itself is out of the test's reach, so only the request for it is recorded.
  const log = join(computer.home, "lifetime.log")
  const program = await app.evaluate(({ app, dialog }, file) => {
    const { appendFileSync } = process.getBuiltinModule("node:fs")
    app.relaunch = () => appendFileSync(file, "relaunch\n")
    dialog.showErrorBox = (title, text) => appendFileSync(file, `${title} ${text}\n`)
    return process.execPath
  }, log)
  const left = app.waitForEvent("close")
  await closeWindow(app)
  const again = () => once(spawn(program, [DESKTOP, `--user-data-dir=${computer.data}`], { env: { ...computer.env }, stdio: "ignore" }), "exit")
  expect(await Promise.all([again(), again()])).toEqual([[0, null], [0, null]])
  await left
  expect(await readFile(log, "utf8")).toBe("relaunch\n")
})

test("#11 choosing a product opens its own site beside the console", async ({ start }) => {
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await serveProduct(app, "mentat", PAGE)
  await window.getByRole("button", { name: "Sign in to Mentat" }).click()
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toHaveAttribute("aria-pressed", "true")

  const view = () => app.evaluate(({ BrowserWindow }) => {
    const view = BrowserWindow.getAllWindows()[0]?.contentView.children[0]
    if (!view || !("webContents" in view)) return undefined
    const contents = view.webContents as Electron.WebContents
    return { visible: view.getVisible(), bounds: view.getBounds(), url: contents.getURL() }
  })
  await expect.poll(view).toMatchObject({ visible: true, url: "https://mentat.business/dashboard" })
  expect(await app.evaluate(({ webContents }) => webContents.getAllWebContents()
    .find(contents => contents.getURL().startsWith("https://mentat.business"))
    ?.executeJavaScript("[typeof window.workbench, typeof require, typeof process]"))).toEqual(["undefined", "undefined", "undefined"])
  const slot = await window.locator(".slot").evaluate(element => {
    const { left, top, right, bottom } = element.getBoundingClientRect()
    const [x, y] = [Math.round(left), Math.round(top)]
    return { x, y, width: Math.round(right) - x, height: Math.round(bottom) - y }
  })
  expect((await view())?.bounds).toEqual(slot)

  // Another tab can be added while this one stays open.
  await window.getByRole("button", { name: "Sign in to another product" }).click()
  await expect.poll(async () => (await view())?.visible).toBe(false)
  await expect(window.getByRole("button", { name: "Sign in to Fuseki" })).toBeVisible()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect.poll(async () => (await view())?.visible).toBe(true)

  // The site can't leave the product.
  await app.evaluate(({ webContents }) => webContents.getAllWebContents()
    .find(contents => contents.getURL().startsWith("https://mentat.business"))?.executeJavaScript("document.querySelector('a').click()"))
  await expect(window.getByText("elsewhere.test isn’t part of Mentat, so it can’t open here.")).toBeVisible()
  await expect.poll(view).toMatchObject({ visible: true, url: "https://mentat.business/dashboard" })

  // Settings covers the site, and coming back shows it again.
  await window.getByRole("button", { name: "Settings" }).click()
  await expect.poll(async () => (await view())?.visible).toBe(false)
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await expect.poll(async () => (await view())?.visible).toBe(true)
})

test("a refused link says what can't open, and mentions sign-in only while signing in", async ({ start }) => {
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await serveProduct(app, "mentat", `<h1>Product page</h1>
    <a id="mail" href="mailto:member@example.test">Mail</a>
    <a id="blank" href="about:blank" target="_blank">Blank</a>
    <a id="docs" href="https://docs.example.test/help" target="_blank">Docs</a>
    <a id="realm" href="https://keycloak.quantarcane.io/realms/mentat/login">Sign in</a>
    <a id="google" href="https://accounts.google.com/o/oauth2">Google</a>`)
  await window.getByRole("button", { name: "Sign in to Mentat" }).click()
  const notice = window.locator(".notice")
  const site = <T>(script: string): Promise<T> => app.evaluate(({ webContents }, code) => webContents.getAllWebContents()
    .find(contents => contents.getURL().startsWith("https:"))?.executeJavaScript(code), script)
  const choose = (id: string) => site(`document.getElementById("${id}").click()`)
  const at = (path: string) => expect.poll(() => site<string>("document.readyState + location.pathname").catch(() => "")).toBe(`complete${path}`)

  await at("/dashboard")
  await choose("docs")
  await expect(notice).toHaveText("docs.example.test isn’t part of Mentat, so it can’t open here.")
  await choose("mail")
  await expect(notice).toHaveText("That link can’t open here.")
  await choose("docs")
  await expect(notice).toContainText("docs.example.test")
  await choose("blank")
  await expect(notice).toHaveText("That link can’t open here.")

  await choose("realm")
  await at("/realms/mentat/login")
  await expect(notice).toBeHidden()
  await choose("google")
  await expect(notice).toHaveText("accounts.google.com can’t open here. Sign in with your email and password.")
})

test("a lost product connection explains itself and reloads", async ({ start }) => {
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await serveProduct(app, "fuseki", undefined)
  await window.getByRole("button", { name: "Sign in to Fuseki" }).click()
  await expect(window.getByRole("heading", { name: "Couldn’t load Fuseki" })).toBeVisible()
  await serveProduct(app, "fuseki", PAGE)
  await window.getByRole("button", { name: "Reload", exact: true }).click()
  await expect(window.getByRole("heading", { name: "Couldn’t load Fuseki" })).toBeHidden()
})
