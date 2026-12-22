import { hostname } from "node:os"

import type { Page } from "@playwright/test"

import { DESKTOP_2, type FakeRoutine } from "../fixtures/product-runner.ts"
import { openSite } from "./agent-session.ts"
import { openRoutines, routineList } from "./routines.ts"
import { expect, expectToFit, resize, test, type Products, type Workbench } from "./workbench.ts"

const LINKER: FakeRoutine = { project: "Shop", name: "Nightly linker", schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isEnabled: false, agentName: "Producer" }
/** A moment as this computer's clock shows it. */
const shown = (utc: string) => new Date(utc).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
const rowOf = (window: Page, label: string) => routineList(window).getByRole("listitem", { name: label })
const tickOf = (window: Page, label: string) => window.getByRole("checkbox", { name: `Run ${label} automatically on this computer` })
const panelOf = (window: Page, name: string) => window.getByRole("region", { name: `Run ${name} on this computer?` })

/** A member who is signed in to the three products, on the Routines page. */
async function signedIn(products: Products, start: () => Promise<Workbench>): Promise<Workbench> {
  const now = new Date("2026-12-22T06:10:00Z")
  for (const { runner } of [products.mentat, products.fuseki, products.benevox]) runner.now = () => now
  const workbench = await start()
  const { app, window } = workbench
  await window.getByRole("button", { name: "Set up later" }).click()
  for (const product of ["mentat", "fuseki", "benevox"] as const) await openSite(products, app, window, product)
  await openRoutines(window)
  return workbench
}

test("See every routine: each product's own, with their schedule, zone and next time on this computer's clock", async ({ products, start }) => {
  products.mentat.routines = [LINKER, { ...LINKER, project: "Club", name: "Heartbeat", schedule: "0 8,16 * * *" }]
  products.fuseki.routines = [{ ...LINKER, project: "Launch", name: "Weekly linker", schedule: "0 9 * * 1", timeZone: "UTC" }]
  products.benevox.routines = [{ ...LINKER, project: "Builders", name: "Nightly distiller", timeZone: "UTC" }]
  const { app, window } = await signedIn(products, start)

  const groups = routineList(window).getByRole("group")
  await expect(groups).toHaveCount(3)
  for (const [index, product, label, schedule, next] of [
    [0, "Mentat", "Mentat · Shop · Nightly linker", "Every day at 01:00, Europe/Bucharest", "2026-12-22T23:00:00Z"],
    [0, "Mentat", "Mentat · Club · Heartbeat", "Every day at 08:00 and 16:00, Europe/Bucharest", "2026-12-22T14:00:00Z"],
    [1, "Fuseki", "Fuseki · Launch · Weekly linker", "Mondays at 09:00, UTC", "2026-12-28T09:00:00Z"],
    [2, "Benevox", "Benevox · Builders · Nightly distiller", "Every day at 01:00, UTC", "2026-12-23T01:00:00Z"],
  ] as const) {
    await expect(groups.nth(index).getByRole("heading", { name: product })).toBeVisible()
    const row = groups.nth(index).getByRole("listitem", { name: label })
    await expect(row).toContainText(schedule)
    await expect(row).toContainText(`Next ${shown(next)}`)
    await expect(row.locator(".state")).toHaveText("Off")
    await expect(row.getByText("Run automatically on this computer")).toBeVisible()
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
  await computer.install("codex", { version: "0.179.0", signedIn: false })
  products.mentat.routines = [LINKER, { ...LINKER, name: "Price watch", paidServices: ["Treg"] }]
  const { app, window } = await signedIn(products, start)
  const label = "Mentat · Shop · Nightly linker"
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
  await expect(fact("Who does the work?")).toContainText("Uses the allowance of the account signed in to Codex.")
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

test("a routine that couldn't be turned on or off says why, and stays as it is", async ({ products, start }) => {
  products.mentat.routines = [LINKER]
  const { window } = await signedIn(products, start)
  const label = "Mentat · Shop · Nightly linker"
  const tick = tickOf(window, label)
  const panel = panelOf(window, "Nightly linker")
  await tick.click()
  await expect(panel).toContainText("the inbox of Shop in Mentat")
  // Another member was faster.
  products.mentat.runner.runOn("Nightly linker", DESKTOP_2)
  await panel.getByRole("button", { name: "Turn on" }).click()
  await expect(panel.getByRole("alert")).toHaveText("Couldn’t turn this on. This routine runs on DESKTOP-2.")
  await expect(rowOf(window, label).locator(".state")).toHaveText("Off here · runs on DESKTOP-2")
  await window.screenshot({ path: "artifacts/screens/routine-not-on.png" })
  products.mentat.runner.runOn("Nightly linker", null)
  await panel.getByRole("button", { name: "Retry" }).click()
  await expect(tick).toBeChecked()

  products.server.silent = /routine-runner/
  await tick.click()
  await expect(rowOf(window, label).locator(".state")).toHaveText("Turning off…")
  await expect(rowOf(window, label).getByRole("alert")).toContainText("Couldn’t turn this off. Mentat didn't answer in time.", { timeout: 20_000 })
  await expect(tick).toBeChecked()
  await window.screenshot({ path: "artifacts/screens/routine-not-off.png" })
  products.server.silent = undefined
  await rowOf(window, label).getByRole("button", { name: "Retry" }).click()
  await expect(rowOf(window, label).locator(".state")).toHaveText("Off")
})

test("the last run is said under its routine, and its report opens on the product's tab", async ({ products, start }) => {
  const url = `${products.mentat.product.origin}/dashboard/business-intelligence/runs?runId=1`
  const last = { startId: "0199f0d0-0000-7000-8000-0000000000d1", kind: "Scheduled", reason: null, endedBy: null, atUtc: "2026-12-21T23:04:00Z" } as const
  products.mentat.routines = [
    { ...LINKER, last: { ...last, state: "Completed", url } },
    { ...LINKER, name: "Heartbeat", last: { ...last, state: "Missed", reason: "Computer was not available", url: null } },
    { ...LINKER, name: "Price watch", last: { ...last, state: "Completed", url: "https://example.test/runs?runId=1" } },
  ]
  const { window } = await signedIn(products, start)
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
