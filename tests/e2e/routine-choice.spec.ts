import { hostname } from "node:os"

import type { Page } from "@playwright/test"

import { DESKTOP_2, placeId } from "../fixtures/product-runner.ts"
import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { openSite, signInOnItsPage } from "./agent-session.ts"
import { consent, helper, LINKER, LINKER_LABEL, openProduct, openRoutines, panelOf, PluginEntry, routineList, rowOf, shown, test, tickOf, turnOn } from "./routines.ts"
import { expect, expectToFit, resize, row, shorten, siteOf, type Products, type Workbench } from "./workbench.ts"

/** The state that a row says beside its dot. */
const stateOf = (window: Page, label: string) => rowOf(window, label).locator(".state")

/** A member who is signed in to the three products, on the Routines page. */
async function signedIn(products: Products, start: () => Promise<Workbench>, open = openRoutines): Promise<Workbench> {
  const now = new Date("2026-12-22T06:10:00Z")
  for (const { runner } of [products.mentat, products.fuseki, products.benevox]) runner.now = () => now
  const workbench = await start()
  const { app, window } = workbench
  await window.getByRole("button", { name: "Set up later" }).click()
  for (const product of ["mentat", "fuseki", "benevox"] as const) await openSite(products, app, window, product)
  await open(window)
  return workbench
}

test("See every routine: each product on a tab of its own, with its projects, their schedules and zones", async ({ products, start }) => {
  products.mentat.routines = [LINKER, { ...LINKER, project: "Club", name: "Heartbeat", schedule: "0 8,16 * * *" }]
  products.fuseki.routines = [{ ...LINKER, project: "Launch", name: "Weekly linker", schedule: "0 9 * * 1", timeZone: "UTC" }]
  products.benevox.routines = [{ ...LINKER, project: "Builders", name: "Nightly distiller", timeZone: "UTC" }]
  const { app, window } = await signedIn(products, start)

  await expect(routineList(window).getByRole("tab")).toHaveText(["MentatNone on here", "BenevoxNone on here", "FusekiNone on here"])
  for (const [product, project, label, name, schedule] of [
    ["Fuseki", "Launch Fuseki project", "Fuseki · Launch · Weekly linker", "Weekly linker", "Mondays at 09:00, UTC"],
    ["Benevox", "Builders Benevox channel", "Benevox · Builders · Nightly distiller", "Nightly distiller", "Every day at 01:00, UTC"],
    ["Mentat", "Shop Mentat project", "Mentat · Shop · Nightly linker", "Nightly linker", "Every day at 01:00, Europe/Bucharest"],
    ["Mentat", "Club Mentat project", "Mentat · Club · Heartbeat", "Heartbeat", "Every day at 08:00 and 16:00, Europe/Bucharest"],
  ] as const) {
    await openProduct(window, product)
    const rows = routineList(window).getByRole("group", { name: project }).getByRole("listitem")
    await expect(rows).toHaveCount(1)
    const row = rowOf(window, label)
    await expect(row.locator("strong")).toHaveText(name)
    // The time is said once it is on, and in the panel before.
    await expect(rows).toHaveText(`${name}Off${schedule}Run now`)
    await expect(tickOf(window, label)).not.toBeChecked()
    await expect(tickOf(window, label)).toBeEnabled()
  }
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await resize(app, window, width, height)
    await expectToFit(window)
    await window.screenshot({ path: `artifacts/screens/routine-choice-${width}.png` })
  }
})

test("Review before turning on, Turn on, Turn off", async ({ computer, products, start }) => {
  await computer.install("claude", { version: "2.1.352", signedIn: true, email: "payer@example.test" })
  await computer.install("codex", { version: "0.179.0", signedIn: true })
  products.mentat.routines = [LINKER, { ...LINKER, name: "Price watch", paidServices: ["Treg"] }]
  const { app, window } = await signedIn(products, start, turnOn)
  const label = LINKER_LABEL
  const tick = tickOf(window, label)
  const panel = panelOf(window, "Nightly linker")

  await tick.click()
  await expect(panel).toBeFocused()
  const fact = (name: string) => panel.locator("dl > div").filter({ has: window.getByText(name, { exact: true }) }).locator("dd")
  await expect(fact("When")).toHaveText(`Every day at 01:00, Europe/Bucharest. Next ${shown("2026-12-22T23:00:00Z")} on this computer’s clock.`)
  await expect(fact("Computer")).toHaveText(hostname())
  await expect(fact("Who does the work?")).toContainText("Uses the allowance of payer@example.test.")
  await expect(panel.getByRole("radio", { name: "Claude Code" })).toBeChecked()
  await expect(fact("Works in Mentat as")).toHaveText("member@example.test. It keeps this account until you turn it off.")
  await expect(fact("May use")).toHaveText("Mentat’s tools, the web and your own tools in Claude Code. No paid service.")
  await expect(fact("Report arrives in")).toHaveText("the inbox of Shop in Mentat")
  await expect(panel).toContainText("It never touches your tabs, page or terminal.")
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await resize(app, window, width, height)
    await expectToFit(window)
    await panel.scrollIntoViewIfNeeded()
    await window.screenshot({ path: `artifacts/screens/routine-panel-${width}.png` })
  }
  await resize(app, window, 1440, 900)

  // Reading, choosing an agent, Escape and Cancel change nothing.
  await panel.getByRole("radio", { name: "Codex" }).check()
  await expect(fact("Who does the work?")).toContainText(/Uses the allowance of (the account signed in to Codex|.+@.+)\./)
  await expect(fact("May use")).toContainText("your own tools in Codex")
  await window.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(tick).toBeFocused()
  await window.keyboard.press("Space")
  await panel.getByRole("button", { name: "Cancel" }).click()
  await expect(panel).toBeHidden()
  await expect(tick).not.toBeChecked()
  expect(products.mentat.calls.filter(({ method }) => method === "PUT")).toEqual([])

  // One panel at a time, and a paid service is named when the instructions name it.
  await tick.click()
  await tickOf(window, "Mentat · Shop · Price watch").click()
  await expect(panel).toBeHidden()
  await expect(panelOf(window, "Price watch")).toContainText("your own tools in Claude Code, and Treg, which costs balance, because its instructions name it.")

  await tick.click()
  await panel.getByRole("radio", { name: "Codex" }).check()
  await panel.getByRole("button", { name: "Turn on" }).click()
  await expect(panel).toBeHidden()
  await expect(tick).toBeChecked()
  await expect(rowOf(window, label).locator(".state")).toHaveText("On")
  await expect(rowOf(window, label)).toContainText(`Next ${shown("2026-12-22T23:00:00Z")}`)
  expect(products.mentat.runner.standing("Nightly linker")).toMatchObject({ isOn: true, runner: { computerName: hostname(), kind: "Workbench", agent: "codex", account: { name: "member@example.test" } } })
  await window.screenshot({ path: "artifacts/screens/routine-on.png" })

  await tick.click()
  await expect(tick).not.toBeChecked()
  await expect(rowOf(window, label).locator(".state")).toHaveText("Off")
  expect(products.mentat.runner.standing("Nightly linker")).toEqual({ isOn: false, runner: null })
})

test("One tick scans every project: the panel names them before anything is switched on, and has nothing to turn on while there is none", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const onProjects: string[] = []
  products.mentat.routines = [LINKER, { ...LINKER, project: "All projects", onProjects, name: "Environment Scanner", schedule: "0 6 * * *" }]
  const { app, window } = await signedIn(products, start, turnOn)
  const label = "Mentat · All projects · Environment Scanner"
  const panel = panelOf(window, "Environment Scanner")
  const scans = panel.locator("dl > div").filter({ has: window.getByText("Scans", { exact: true }) }).locator("dd")
  const turnOnHere = panel.getByRole("button", { name: "Turn on" })
  const none = "No project yet. In Mentat, a project needs its idea written and, on its Routines tab, “Include this project” switched on. Then turn this on."
  const picture = async (name: string) => {
    for (const [width, height] of [[390, 844], [1440, 900]] as const) {
      await resize(app, window, width, height)
      await expectToFit(window)
      await panel.scrollIntoViewIfNeeded()
      await window.screenshot({ path: `artifacts/screens/routine-${name}-${width}.png` })
    }
  }

  await tickOf(window, label).click()
  await expect(scans).toHaveText(none)
  await expect(turnOnHere).toHaveAttribute("aria-disabled", "true")
  await expect(turnOnHere).toHaveAccessibleDescription(none)
  await picture("scans-none")
  await turnOnHere.click({ force: true })
  expect(products.mentat.calls.filter(({ method }) => method === "PUT")).toEqual([])

  // The open panel hears of each project's idea with the next look at the routines.
  for (const name of ["Fuseki", "Mentat"]) {
    onProjects.push(name)
    await window.evaluate(() => self.workbench.routines({ action: "refresh" }))
    await expect(scans).toHaveText(onProjects.join(", "))
  }
  await picture("scans")
  expect(products.mentat.runner.standing("Environment Scanner")).toEqual({ isOn: false, runner: null })
  await turnOnHere.click()
  await expect(tickOf(window, label)).toBeChecked()

  await tickOf(window, LINKER_LABEL).click()
  await expect(panelOf(window, "Nightly linker")).toContainText("the inbox of Shop in Mentat")
  await expect(panelOf(window, "Nightly linker").getByText("Scans", { exact: true })).toHaveCount(0)
})

test("a routine that couldn't be turned on or off says why, and stays as it is", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  products.mentat.routines = [LINKER]
  const { window } = await signedIn(products, start, turnOn)
  const label = LINKER_LABEL
  const tick = tickOf(window, label)
  const panel = panelOf(window, "Nightly linker")
  await tick.click()
  await expect(panel).toContainText("the inbox of Shop in Mentat")
  // Another member was faster, so this one reads about that computer before anything changes.
  products.mentat.runner.runOn("Nightly linker", DESKTOP_2)
  await panel.getByRole("button", { name: "Turn on" }).click()
  await expect(window.getByRole("region", { name: "DESKTOP-2 runs this now" }).getByRole("button", { name: "Move here" })).toBeVisible()
  await expect(stateOf(window, label)).toHaveText("Off here · runs on DESKTOP-2")
  expect(products.mentat.runner.standing("Nightly linker").runner?.computerName).toBe("DESKTOP-2")
  await window.keyboard.press("Escape")
  products.mentat.runner.runOn("Nightly linker", null)
  await tick.click()
  await panel.getByRole("button", { name: "Turn on" }).click()
  await expect(tick).toBeChecked()

  products.server.silent = /routine-runner/
  await tick.click()
  await expect(rowOf(window, label).locator(".state")).toHaveText("Turning off…")
  await expect(rowOf(window, label).getByRole("alert")).toContainText("Couldn’t turn this off. Mentat didn't answer in time.", { timeout: 20_000 })
  await expect(tick).toBeChecked()
  await window.screenshot({ path: "artifacts/screens/routine-not-off.png" })
  products.server.silent = undefined
  await rowOf(window, label).getByRole("button", { name: "Retry" }).press("Enter")
  await expect(rowOf(window, label).locator(".state")).toHaveText("Off")
  // The message went with its button, and the keyboard stays in the row.
  await expect(tick).toBeFocused()
})

test("A requirement is missing, Return from setup: each is named with its way to Settings, and the same panel is back once it is ready", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: false })
  products.mentat.routines = [LINKER]
  const { app, window } = await signedIn(products, start)
  const tick = tickOf(window, LINKER_LABEL)
  const panel = panelOf(window, "Nightly linker")
  const missing = panel.getByRole("listitem")
  const turnOnHere = panel.getByRole("button", { name: "Turn on" })
  const settings = window.getByRole("heading", { name: "Agents and tools" })

  await tick.click()
  await panel.getByRole("radio", { name: "Codex" }).check()
  await expect(missing).toHaveText(["Background routines are off.Finish setup", "Codex isn't installed.Finish setup"])
  await expect(turnOnHere).toHaveAttribute("aria-disabled", "true")
  await expect(turnOnHere).toHaveAccessibleDescription("Finish setup first.")
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await resize(app, window, width, height)
    await expectToFit(window)
    await panel.scrollIntoViewIfNeeded()
    await window.screenshot({ path: `artifacts/screens/routine-needs-${width}.png` })
  }
  await resize(app, window, 1440, 900)

  // Leaving Settings by hand keeps nothing.
  await missing.nth(0).getByRole("button", { name: "Finish setup" }).click()
  await expect(settings).toBeVisible()
  await openRoutines(window)
  await expect(panel).toBeHidden()

  await tick.click()
  await expect(missing).toHaveText(["Background routines are off.Finish setup", "Claude Code is signed out.Finish setup"])
  await missing.nth(0).getByRole("button", { name: "Finish setup" }).click()
  await expect(row(window, "background-routines")).toBeFocused()
  await row(window, "background-routines").getByRole("button", { name: "Enable" }).click()
  await consent(window)
  await expect(missing).toHaveText(["Claude Code is signed out.Finish setup"], { timeout: 60_000 })
  await expect(panel.getByRole("radio", { name: "Claude Code" })).toBeChecked()

  // The member signs in to the agent, which its row finds out.
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, email: "payer@example.test" })
  await missing.getByRole("button", { name: "Finish setup" }).click()
  await expect(panel).toContainText("Uses the allowance of payer@example.test.")
  await expect(panel).toContainText("Every day at 01:00, Europe/Bucharest.")
  await expect(missing).toHaveCount(0)
  expect(products.mentat.runner.standing("Nightly linker").isOn).toBe(false)

  // Somebody signs out on the product's tab before the member turns it on, and in again.
  products.mentat.member = "signedOut"
  await expect(missing).toHaveText(["Nobody is signed in to Mentat.Finish setup"], { timeout: 60_000 })
  await missing.getByRole("button", { name: "Finish setup" }).click()
  await expect(window.locator("[data-product=mentat]")).toBeFocused()
  // The row's own button leads to the tab, which is still on the way.
  await window.getByRole("button", { name: "Sign in to Mentat" }).click()
  await signInOnItsPage(app, products.mentat)
  await expect(turnOnHere).toHaveAttribute("aria-disabled", "false")
  await turnOnHere.click()
  await expect(tick).toBeChecked()
})

test("Another computer runs it, Move it here, A failed move", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  products.mentat.routines = [{ ...LINKER, isEnabled: true, runner: DESKTOP_2 }]
  const { app, window } = await signedIn(products, start, turnOn)
  const tick = tickOf(window, LINKER_LABEL)
  const { runner } = products.mentat
  await expect(stateOf(window, LINKER_LABEL)).toHaveText("Off here · runs on DESKTOP-2")

  await tick.click()
  const panel = window.getByRole("region", { name: "DESKTOP-2 runs this now" })
  await expect(panel).toContainText("Every day at 01:00, Europe/Bucharest.")
  await expect(panel).toContainText("Its instructions, schedule and earlier runs stay as they are. DESKTOP-2 stops starting it.")
  await window.screenshot({ path: "artifacts/screens/routine-move.png" })
  await panel.getByRole("button", { name: "Cancel" }).click()
  expect(runner.standing("Nightly linker").runner?.computerName).toBe("DESKTOP-2")

  await tick.click()
  const restore = await shorten(app, 15_000)
  products.server.silent = /routine-runner/
  await panel.getByRole("button", { name: "Move here" }).click()
  await expect(panel.getByRole("button", { name: "Moving…" })).toBeVisible()
  await expect(panel.getByRole("alert")).toHaveText("Couldn’t move this routine. DESKTOP-2 still runs it.")
  await expect(panel.getByRole("button", { name: "Cancel" })).toBeVisible()
  await window.screenshot({ path: "artifacts/screens/routine-not-moved.png" })
  products.server.silent = undefined
  await restore()

  await panel.getByRole("button", { name: "Retry" }).click()
  await expect(tick).toBeChecked()
  await expect(tick).toBeFocused()
  await expect(stateOf(window, LINKER_LABEL)).toHaveText("On")
  expect(runner.standing("Nightly linker")).toMatchObject({ isOn: true, runner: { computerName: hostname(), agent: "claude-code" } })
})

test("Move from the plugin to Workbench, and back: the plugin's entry goes, and one that stays is said until it is gone", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  // The plugin on this computer is another runner than Workbench there.
  const plugin = { ...DESKTOP_2, computerName: hostname(), kind: "Plugin", lastContactUtc: null } as const
  products.mentat.routines = [{ ...LINKER, isEnabled: true, runner: plugin }]
  const entry = new PluginEntry(computer, products.mentat.product, placeId(0))
  await entry.add({ stays: true })
  const { app, window } = await signedIn(products, start, turnOn)
  const tick = tickOf(window, LINKER_LABEL)
  await expect(stateOf(window, LINKER_LABEL)).toHaveText(`Off here · runs on ${hostname()} · plugin`)
  await expect(tick).not.toBeChecked()

  await tick.click()
  const panel = window.getByRole("region", { name: `${hostname()} runs this now` })
  await expect(panel).toContainText("Its instructions, schedule and earlier runs stay as they are. The plugin stops starting it.The plugin’s entry is removed from this computer.")
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await resize(app, window, width, height)
    await expectToFit(window)
    await panel.scrollIntoViewIfNeeded()
    await window.screenshot({ path: `artifacts/screens/routine-from-plugin-${width}.png` })
  }
  await resize(app, window, 1440, 900)
  await panel.getByRole("button", { name: "Move here" }).click()
  await expect(tick).toBeChecked()
  expect(products.mentat.runner.standing("Nightly linker").runner).toMatchObject({ kind: "Workbench", computerName: hostname() })
  const left = rowOf(window, LINKER_LABEL).getByRole("alert")
  await expect(left).toContainText(/This computer runs it now\. The plugin’s old entry couldn’t be removed: .+\. It starts nothing\./)
  await window.screenshot({ path: "artifacts/screens/routine-entry-left.png" })

  await entry.add({ stays: false })
  await left.getByRole("button", { name: "Retry" }).press("Enter")
  await expect(left).toBeHidden()
  await expect(tick).toBeFocused()
  expect(await entry.isThere()).toBe(false)
  await expect(tick).toBeChecked()

  // The member switches it on through the plugin and agrees to the move.
  products.mentat.runner.runOn("Nightly linker", plugin)
  await window.getByRole("button", { name: "Settings" }).click()
  await openRoutines(window)
  await expect(stateOf(window, LINKER_LABEL)).toHaveText(`Off here · runs on ${hostname()} · plugin`)
  await expect(tick).not.toBeChecked()
})

test("On, but no computer; No permission; Switched off in the product; Background routines are turned off", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  products.mentat.routines = [LINKER, { ...LINKER, name: "Heartbeat" }, { ...LINKER, name: "Price watch", isEnabled: true }]
  products.fuseki.routines = [{ ...LINKER, project: "Launch", name: "Weekly linker" }]
  products.fuseki.runner.canManage = false
  const { window } = await signedIn(products, start, turnOn)
  const { runner } = products.mentat
  await expect(stateOf(window, "Mentat · Shop · Price watch")).toHaveText("No computer runs this yet")
  await openProduct(window, "Fuseki")
  await expect(tickOf(window, "Fuseki · Launch · Weekly linker")).toBeDisabled()
  await expect(tickOf(window, "Fuseki · Launch · Weekly linker")).toHaveAccessibleDescription("You need permission to manage this project’s routines.")
  await openProduct(window, "Mentat")
  for (const name of ["Nightly linker", "Heartbeat"]) {
    await tickOf(window, `Mentat · Shop · ${name}`).click()
    await panelOf(window, name).getByRole("button", { name: "Turn on" }).click()
    await expect(stateOf(window, `Mentat · Shop · ${name}`)).toHaveText("On")
  }

  // Somebody else switches one off on the product's own page. The next look at Routines says so.
  runner.runOn("Heartbeat", null)
  await window.getByRole("button", { name: "Settings" }).click()
  await openRoutines(window)
  await expect(stateOf(window, "Mentat · Shop · Heartbeat")).toHaveText("Off")
  await expect(tickOf(window, "Mentat · Shop · Heartbeat")).not.toBeChecked()

  await helper(window).getByRole("button", { name: "Stop" }).click()
  const paused = `Paused: background routines are off on ${hostname()}`
  await expect(stateOf(window, LINKER_LABEL)).toHaveText(paused)
  await expect(tickOf(window, LINKER_LABEL)).toBeChecked()
  await expect.poll(() => runner.standing("Nightly linker").runner?.pausedSinceUtc).not.toBeNull()
  await window.screenshot({ path: "artifacts/screens/routine-paused.png" })
  await helper(window).getByRole("button", { name: "Enable" }).click()
  await consent(window)
  await expect(stateOf(window, LINKER_LABEL)).toHaveText("On", { timeout: 60_000 })
  await expect.poll(() => runner.standing("Nightly linker").runner?.pausedSinceUtc).toBeNull()
})

test("the last run is said under its routine, and its report opens on the product's tab", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const url = `${products.mentat.product.origin}/dashboard/business-intelligence/runs?runId=1`
  const last = { startId: "0199f0d0-0000-7000-8000-0000000000d1", kind: "Scheduled", reason: null, endedBy: null, atUtc: "2026-12-21T23:04:00Z" } as const
  products.mentat.routines = [
    { ...LINKER, last: { ...last, state: "Completed", url } },
    { ...LINKER, name: "Heartbeat", last: { ...last, state: "Missed", reason: "Computer was not available", url: null } },
    { ...LINKER, name: "Price watch", last: { ...last, state: "Completed", url: "https://example.test/runs?runId=1" } },
  ]
  const { window } = await signedIn(products, start, turnOn)
  await expect(rowOf(window, "Mentat · Shop · Heartbeat")).toContainText(`Missed ${shown("2026-12-21T23:04:00Z")}: Computer was not available`)
  await expect(rowOf(window, "Mentat · Shop · Heartbeat").getByRole("button", { name: "Open report" })).toHaveCount(0)
  // A page that isn't the product's own stays closed, and the row says so.
  const foreign = rowOf(window, "Mentat · Shop · Price watch")
  await foreign.getByRole("button", { name: "Open report" }).click()
  await expect(foreign.getByRole("alert")).toContainText("Couldn’t open the report. Mentat named a page that isn't its own, so it stays closed.")
  await expect(foreign.getByRole("button", { name: "Open report" })).toHaveAttribute("aria-disabled", "false")

  const label = "Mentat · Shop · Nightly linker"
  const row = rowOf(window, label)
  await expect(row).toContainText(`Completed ${shown("2026-12-21T23:04:00Z")}`)
  await tickOf(window, label).click()
  await panelOf(window, "Nightly linker").getByRole("button", { name: "Turn on" }).click()
  await expect(row.locator(".state")).toHaveText("On")
  // While the report is slow the row says so, and the routine can still be turned off.
  const release = products.server.hold(/\/runs/)
  await row.getByRole("button", { name: "Open report" }).click()
  await expect(row.getByRole("button", { name: "Opening…" })).toHaveAttribute("aria-disabled", "true")
  await window.screenshot({ path: "artifacts/screens/routine-report-opening.png" })
  await tickOf(window, label).click()
  await expect(row.locator(".state")).toHaveText("Off")
  expect(products.mentat.runner.standing("Nightly linker")).toEqual({ isOn: false, runner: null })
  release()
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => products.mentat.calls.map(call => call.url)).toContain(url.split("?")[0])
})

test("Offer it to administrators: one without an organisation signs in, stays signed in and has the World scanner", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { mentat } = products
  mentat.routines = [LINKER]
  mentat.adminRoutines = [{ name: "World scanner", schedule: "0 6 * * *", timeZone: "Europe/Bucharest", isEnabled: false }]
  mentat.isAdministrator = true
  mentat.member = "noOrganisation"
  const { app, window } = await start()
  await products.serveTools(app)
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()
  const tab = window.getByRole("button", { name: "Mentat", exact: true })
  await tab.click()
  await expect.poll(() => siteOf(app, mentat)?.url()).toBe(`${mentat.product.origin}/dashboard/platform`)
  await expect(tab).not.toHaveClass("out")
  await openRoutines(window)
  await expect(rowOf(window, "Mentat · World scanner").getByRole("button", { name: "Run now" })).toBeVisible()
  // Every look at the tab asks the product again.
  await window.getByRole("button", { name: "Workspace" }).click()
  await tab.click()
  await expect.poll(() => siteOf(app, mentat)?.getByRole("heading").textContent()).toBe("Platform")
  await expect(window.getByText("Access denied.")).toHaveCount(0)
})

test("Offer it to administrators: the World scanner stands under Mentat for them alone, and goes with the role", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { mentat } = products
  mentat.routines = [LINKER]
  const url = `${mentat.product.origin}/dashboard/platform/opportunity-scanner/scans/1`
  mentat.adminRoutines = [{
    name: "World scanner", schedule: "0 6 * * *", timeZone: "Europe/Bucharest", isEnabled: false,
    last: { startId: "0199f0d0-0000-7000-8000-0000000000d1", kind: "Scheduled", state: "Completed", reason: null, endedBy: null, atUtc: "2026-12-21T04:20:00Z", url },
  }]
  mentat.adminRunner.now = () => new Date("2026-12-22T06:10:00Z")
  const { window } = await signedIn(products, start, turnOn)
  const label = "Mentat · World scanner"
  // Members never see it, and nothing says that something was refused.
  await expect(rowOf(window, "Mentat · Shop · Nightly linker")).toBeVisible()
  await expect(routineList(window)).not.toContainText(/World scanner|Access denied/)

  mentat.isAdministrator = true
  await window.evaluate(() => self.workbench.routines({ action: "refresh" }))
  await expect(routineList(window).getByRole("tab")).toHaveCount(3)
  await expect(routineList(window).getByRole("group", { name: "General Not for one project" }).getByRole("listitem")).toHaveCount(1)
  const row = rowOf(window, label)
  await expect(row).toContainText("Every day at 06:00, Europe/Bucharest")
  await expect(row).toContainText("Only administrators see this one")
  await expect(row).toContainText(`Completed ${shown("2026-12-21T04:20:00Z")}`)
  await tickOf(window, label).click()
  await expect(panelOf(window, "World scanner")).toContainText("Scans in Mentat's platform area")
  await window.screenshot({ path: "artifacts/screens/routine-admin.png" })
  await panelOf(window, "World scanner").getByRole("button", { name: "Turn on" }).click()
  await expect(row.locator(".state")).toHaveText("On")
  await expect(row).toContainText(`Next ${shown("2026-12-23T04:00:00Z")}`)
  await expect(row.getByRole("button", { name: "Run now" })).toBeVisible()

  mentat.isAdministrator = false
  await window.evaluate(() => self.workbench.routines({ action: "refresh" }))
  await expect(row).toHaveCount(0)
  await expect(routineList(window)).not.toContainText("Access denied")
  expect(mentat.adminRunner.starts).toEqual([])
})
