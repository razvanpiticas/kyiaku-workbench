import type { Page } from "@playwright/test"

import type { FakeRoutine } from "../fixtures/product-runner.ts"
import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { Startup } from "../fixtures/startup.ts"
import { openSite } from "./agent-session.ts"
import { routineList, turnOn } from "./routines.ts"
import { expect, test as base } from "./workbench.ts"

/** Entries and helpers of a test are real. They carry its own data folder in their name and go when it ends. */
const test = base.extend<{ startup: Startup }>({
  startup: [async ({ computer }, use) => {
    const startup = new Startup(computer)
    await use(startup)
    await startup.clear()
  }, { auto: true }],
})

const LINKER: FakeRoutine = { project: "Shop", name: "Nightly linker", schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isEnabled: false, agentName: "Producer" }
const ONE_O_CLOCK = Date.parse("2026-12-22T23:00:00Z")
/** A moment as this computer's clock shows it. */
const shown = (at: Date) => at.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
const rowOf = (window: Page, label: string) => routineList(window).getByRole("listitem", { name: label })

test("See the result: a routine runs at its time beside the member's window, and its row says what came of it and leads to the report", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, work: "held" })
  const { mentat } = products
  mentat.routines = [LINKER]
  // The product's clock is another one than this computer's. It says one o'clock a few seconds after the routine is on.
  mentat.runner.now = () => new Date("2026-12-22T22:30:00Z")
  const { app, window } = await start()
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await turnOn(window)
  const offset = ONE_O_CLOCK - Date.now() - 20_000
  mentat.runner.now = () => new Date(Date.now() + offset)
  const label = "Mentat · Shop · Nightly linker"
  const row = rowOf(window, label)
  await window.getByRole("checkbox", { name: `Run ${label} automatically on this computer` }).click()
  await window.getByRole("region", { name: "Run Nightly linker on this computer?" }).getByRole("button", { name: "Turn on" }).click()
  await expect(row.locator(".state")).toHaveText("On")

  await expect(row.locator(".state")).toHaveText(/^Running since \d{1,2}:\d{2}/, { timeout: 60_000 })
  await window.screenshot({ path: "artifacts/screens/routine-running.png" })
  // The row says so from the claim on. The agent starts a moment later.
  await expect.poll(async () => (await computer.work("claude")).length).toBe(1)
  const [started] = await computer.work("claude")
  const [run] = mentat.runner.starts
  expect(started?.prompt).toContain("You run the routine \"Nightly linker\" on the project \"Shop\"")
  expect(started?.prompt).toContain(`runId ${run?.runId}`)
  // It has the products' tools and none that sees or moves the page, the tabs or the terminal.
  const { tools = [] } = await computer.ask("claude")
  expect(tools.length).toBeGreaterThan(0)
  expect(tools.filter(({ name }) => !name.startsWith("mentat_"))).toEqual([])

  expect(await computer.ask("claude", "mentat_end_run", { request: { runId: run?.runId, outcome: "Completed", summary: "Twelve links typed." } })).not.toMatchObject({ isError: true })
  await computer.release("claude")
  await expect(row.locator(".state")).toHaveText("On")
  await expect(row).toContainText(`Completed ${shown(run?.at ?? new Date(0))}`)
  await window.screenshot({ path: "artifacts/screens/routine-completed.png" })
  expect(mentat.runner.starts).toHaveLength(1)
  await row.getByRole("button", { name: "Open report" }).click()
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => mentat.calls.map(call => call.url)).toContain(`${mentat.product.origin}/dashboard/runs`)
})
