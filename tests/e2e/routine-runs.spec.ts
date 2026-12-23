import type { ElectronApplication, Page } from "@playwright/test"
import { BACKGROUND_SWITCH } from "@workbench/contracts"

import type { FakeRoutine } from "../fixtures/product-runner.ts"
import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { openSite } from "./agent-session.ts"
import { LINKER, LINKER_LABEL, ONE_O_CLOCK, openRoutines, panelOf, reach, routineList, rowOf, shown, test, tickOf, turnOn } from "./routines.ts"
import { expect, siteOf, tabs, views } from "./workbench.ts"

const PROJECT = { id: "11111111-1111-4111-8111-111111111111", name: "Workbench", records: ["Solo founders"] }
const stateOf = (window: Page, label = LINKER_LABEL) => rowOf(window, label).locator(".state")
/** What the helper does when it is time to look, so that no test waits for the clock. */
const look = (app: ElectronApplication) => app.evaluate(({ app: workbench }, wish) => { workbench.emit("second-instance", {}, [wish]) }, BACKGROUND_SWITCH)

test("See the result, No control of the visible page: a routine runs at its time beside the member's window, and its row says what came of it and leads to the report", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, work: "held" })
  const { mentat } = products
  mentat.routines = [LINKER]
  mentat.projects = [PROJECT]
  // The product's clock is another one than this computer's. It says one o'clock a few seconds after the routine is on.
  mentat.runner.now = () => new Date("2026-12-22T22:30:00Z")
  const { app, window } = await start()
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await turnOn(window)
  reach(products, ONE_O_CLOCK, 20)
  const row = rowOf(window, LINKER_LABEL)
  const seen = async () => ({ views: await views(app), tabs: await tabs(window).count(), page: await siteOf(app, mentat)?.locator("body").innerText() })
  await tickOf(window, LINKER_LABEL).click()
  await panelOf(window, "Nightly linker").getByRole("button", { name: "Turn on" }).click()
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
  // The same change of an agent in the console leads the member to the record.
  const before = await seen()
  expect(await computer.ask("claude", "mentat_update_entry", { request: { projectId: PROJECT.id, entryId: "22222222-2222-4222-8222-222222222222", title: "Makers" } })).not.toMatchObject({ isError: true })
  expect(mentat.changed).toEqual(["Makers"])
  expect(await seen()).toEqual(before)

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

test("The agent is busy elsewhere, Several due at once: they wait for their agent, then run one after another, each once", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, work: "held" })
  const { mentat } = products
  const names = ["Nightly linker", "Nightly distiller", "Heartbeat", "Price watch"]
  const labelOf = (name: string) => `Mentat · Shop · ${name}`
  mentat.routines = names.map((name): FakeRoutine => ({ ...LINKER, name }))
  reach(products, ONE_O_CLOCK, 3600)
  const { app, window } = await start()
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await turnOn(window)
  for (const name of names) {
    await tickOf(window, labelOf(name)).click()
    await panelOf(window, name).getByRole("button", { name: "Turn on" }).click()
    await expect(stateOf(window, labelOf(name))).toHaveText("On")
  }

  mentat.runner.busy.add("Producer")
  reach(products, ONE_O_CLOCK, 0)
  await look(app)
  for (const name of names) await expect(stateOf(window, labelOf(name))).toHaveText("Waiting: Producer is working on another run")
  expect(await computer.work("claude")).toEqual([])
  mentat.runner.busy.clear()
  await look(app)

  for (const [index, name] of names.entries()) {
    await expect(stateOf(window, labelOf(name))).toHaveText(/^Running since/, { timeout: 15_000 })
    for (const later of names.slice(index + 1)) await expect(stateOf(window, labelOf(later))).toHaveText(`Waiting for ${name}`)
    if (index === 0) await window.screenshot({ path: "artifacts/screens/routine-queue.png" })
    await expect.poll(async () => (await computer.work("claude")).length).toBe(index + 1)
    const folder = (await computer.work("claude")).at(-1)?.folder ?? ""
    const run = mentat.runner.starts.find(({ routine }) => routine.name === name)
    await computer.ask("claude", "mentat_end_run", { request: { runId: run?.runId, outcome: "Completed", summary: `${name} is done.` } }, folder)
    await computer.release("claude", folder)
  }
  await expect(rowOf(window, labelOf("Price watch"))).toContainText("Completed")
  expect(mentat.runner.starts.map(({ routine, state }) => [routine.name, state])).toEqual(names.map(name => [name, "Completed"]))
})

test("Run now, Stop, A person's decision is needed: a routine that is off runs at once, ends when the member says so, and leads to what its agent asked", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: false, work: "held" })
  const { mentat } = products
  mentat.routines = [LINKER]
  reach(products, ONE_O_CLOCK, 3600)
  const { app, window } = await start()
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await openRoutines(window)
  const row = rowOf(window, LINKER_LABEL)
  const next = await row.locator(".when").textContent()
  const runNow = row.getByRole("button", { name: "Run now" })

  await runNow.click()
  await expect(row.getByRole("alert")).toContainText("Claude Code is signed out.")
  await window.screenshot({ path: "artifacts/screens/routine-now-signed-out.png" })
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, work: "held" })
  mentat.runner.busy.add("Producer")
  await runNow.click()
  await expect(row.getByRole("alert")).toHaveText("Producer is working on another run.")
  mentat.runner.busy.clear()
  expect(mentat.runner.starts).toEqual([])

  await runNow.click()
  await expect(stateOf(window)).toHaveText(/^Running since/)
  await expect(row.getByRole("alert")).toHaveCount(0)
  expect(await row.locator(".when").textContent()).toBe(next)
  await expect(tickOf(window, LINKER_LABEL)).not.toBeChecked()
  await expect.poll(async () => (await computer.work("claude")).length).toBe(1)
  await window.screenshot({ path: "artifacts/screens/routine-now.png" })
  await row.getByRole("button", { name: "Stop" }).click()
  await expect(row).toContainText("Stopped by member@example.test")
  await expect(stateOf(window)).toHaveText("Off")
  const [stopped] = await computer.work("claude")
  expect(stopped?.prompt).toContain("member@example.test started it with Run now on")
  expect(() => process.kill(stopped?.pid ?? 0, 0)).toThrow()

  await runNow.click()
  await expect.poll(async () => (await computer.work("claude")).length).toBe(2)
  const folder = (await computer.work("claude")).at(-1)?.folder ?? ""
  await computer.ask("claude", "mentat_raise_escalation", { request: { runId: mentat.runner.starts[1]?.runId, title: "Which supplier?" } }, folder)
  await computer.release("claude", folder)
  await expect(stateOf(window)).toHaveText("Waiting for you")
  await window.screenshot({ path: "artifacts/screens/routine-question.png" })
  await row.getByRole("button", { name: "Open question" }).click()
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => siteOf(app, mentat)?.url()).toContain(`/dashboard/inbox?item=${mentat.runner.starts[1]?.question}`)
  expect(mentat.runner.starts.map(({ claim: { kind }, state }) => [kind, state])).toEqual([["RunNow", "Stopped"], ["RunNow", "WaitingForYou"]])
})

test("Scan only the chosen projects, Run now and Stop on all of them: one after another on one row, each with its own report, and nothing once no project is left", async ({ computer, products, start }) => {
  // Studio has its scan switched off, so the product names it nowhere.
  const onProjects = ["Kitchen", "Shop"]
  const label = "Mentat · All projects · Environment Scanner"
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, work: "held" })
  const { mentat } = products
  mentat.routines = [{ project: "All projects", onProjects, name: "Environment Scanner", schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isEnabled: true }]
  reach(products, ONE_O_CLOCK, 3600)
  const { app, window } = await start()
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await turnOn(window)
  await tickOf(window, label).click()
  await panelOf(window, "Environment Scanner").getByRole("button", { name: "Turn on" }).click()
  await expect(stateOf(window, label)).toHaveText("On")
  await expect(routineList(window).getByRole("listitem")).toHaveCount(1)
  const row = rowOf(window, label)
  const { starts } = mentat.runner

  await row.getByRole("button", { name: "Run now" }).click()
  await expect.poll(async () => (await computer.work("claude")).length).toBe(1)
  const [byHand] = await computer.work("claude")
  await computer.ask("claude", "mentat_end_run", { request: { runId: starts[0]?.runId, outcome: "Completed", summary: "Kitchen has rain." } }, byHand?.folder)
  await computer.release("claude", byHand?.folder)
  await expect.poll(async () => (await computer.work("claude")).length).toBe(2)
  await expect(row).toContainText("Completed")
  await window.screenshot({ path: "artifacts/screens/routine-all-projects-now.png" })
  await row.getByRole("button", { name: "Stop" }).click()
  await expect(row).toContainText("Stopped by member@example.test")
  await expect(stateOf(window, label)).toHaveText("On")
  expect(starts.map(({ project, claim: { kind }, state }) => [project, kind, state])).toEqual([["Kitchen", "RunNow", "Completed"], ["Shop", "RunNow", "Stopped"]])
  starts.length = 0

  reach(products, ONE_O_CLOCK, 0)
  await look(app)
  await expect.poll(async () => (await computer.work("claude")).length).toBe(3)
  const kitchen = (await computer.work("claude")).at(-1)
  expect(kitchen?.prompt).toContain("on the project \"Kitchen\"")
  await computer.ask("claude", "mentat_end_run", { request: { runId: starts[0]?.runId, outcome: "Failed", reason: "The weather service didn't answer." } }, kitchen?.folder)
  await computer.release("claude", kitchen?.folder)

  await expect.poll(async () => (await computer.work("claude")).length).toBe(4)
  const shop = (await computer.work("claude")).at(-1)
  expect(shop?.prompt).toContain("on the project \"Shop\"")
  // The row says that Kitchen failed while Shop still runs.
  await expect(row).toContainText("Failed")
  await computer.release("claude", shop?.folder)
  await expect.poll(() => starts.map(({ project, state, reason }) => [project, state, reason])).toEqual([
    ["Kitchen", "Failed", "The weather service didn't answer."],
    ["Shop", "Failed", "The agent ended without a report. What it saved stays."],
  ])

  onProjects.length = 0
  // The page asks each product again every 30 seconds.
  await expect(row.locator(".state")).toHaveText("No projects to scan", { timeout: 45_000 })
  await expect(row).not.toContainText("Next")
  await window.screenshot({ path: "artifacts/screens/routine-all-projects.png" })
})
