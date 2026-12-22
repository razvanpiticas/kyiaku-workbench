import { hostname } from "node:os"

import type { Page } from "@playwright/test"
import { stopTree } from "@workbench/agents"
import { BACKGROUND_SWITCH } from "@workbench/contracts"

import type { FakeStart, ProductRunner } from "../fixtures/product-runner.ts"
import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { openSite, signInOnItsPage } from "./agent-session.ts"
import { LINKER, LINKER_LABEL, openRoutines, panelOf, rowOf, shown, test, tickOf, turnOn } from "./routines.ts"
import { expect, leave, type Products, type Workbench } from "./workbench.ts"

const ONE_O_CLOCK = Date.parse("2026-12-22T23:00:00Z")
const HOUR_MS = 60 * 60_000

/** Lets the product's clock reach `time` so many seconds from now, and go on. */
function reach({ mentat: { runner } }: Products, time: number, seconds: number): void {
  const offset = time - Date.now() - seconds * 1000
  runner.now = () => new Date(Date.now() + offset)
}

/** A member whose computer runs the linker, which is due a few seconds from now. */
async function linkerRunsHere(products: Products, start: () => Promise<Workbench>, seconds: number): Promise<Workbench> {
  const { mentat } = products
  mentat.routines = [LINKER]
  mentat.runner.now = () => new Date(ONE_O_CLOCK - HOUR_MS)
  const workbench = await start()
  const { app, window } = workbench
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await turnOn(window)
  reach(products, ONE_O_CLOCK, seconds)
  await tickOf(window, LINKER_LABEL).click()
  await panelOf(window, "Nightly linker").getByRole("button", { name: "Turn on" }).click()
  await expect(stateOf(window)).toHaveText("On")
  return workbench
}

/** The next start of the same Workbench, on its Routines page. */
async function startAgain(products: Products, start: () => Promise<Workbench>): Promise<Workbench> {
  const workbench = await start()
  await products.serve(workbench.app, "mentat")
  await products.serveTools(workbench.app)
  // Its first look came before the fake product was there. This is how the helper asks for another one.
  await workbench.app.evaluate(({ app }, wish) => { app.emit("second-instance", {}, [wish]) }, BACKGROUND_SWITCH)
  await openRoutines(workbench.window)
  return workbench
}

const stateOf = (window: Page) => rowOf(window, LINKER_LABEL).locator(".state")
const told = ({ starts }: ProductRunner) => starts.map(({ claim: { kind }, state, reason }: FakeStart) => [kind, state, reason])

test("Nobody is signed in: the row says what to do, and the routine runs once after the sign-in", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, work: "done" })
  const { app, window } = await linkerRunsHere(products, start, 20)
  const { mentat, server } = products
  mentat.member = "signedOut"
  await expect(stateOf(window)).toHaveText("Missed: sign in to Mentat as member@example.test", { timeout: 60_000 })
  expect(mentat.runner.starts).toEqual([])
  expect(await computer.work("claude")).toEqual([])
  await window.screenshot({ path: "artifacts/screens/routine-signed-out.png" })

  // The window's own way there. The member is away for longer than the start window.
  reach(products, ONE_O_CLOCK + HOUR_MS, 0)
  await rowOf(window, LINKER_LABEL).getByRole("button", { name: "Sign in", exact: true }).click()
  await signInOnItsPage(app, mentat)
  // The fake agent ends without a report.
  const missed = ["Scheduled", "Missed", `Nobody was signed in to Mentat on ${hostname()}`]
  await expect.poll(() => told(mentat.runner), { timeout: 60_000 }).toEqual([missed, ["CatchUp", "Failed", "The agent ended without a report. What it saved stays."]])
  expect((await computer.work("claude")).map(({ prompt }) => prompt)).toEqual([expect.stringContaining("to catch up on the scheduled times it missed")])
  await openRoutines(window)
  await expect(stateOf(window)).toHaveText("On")
  expect(server.unanswered).toEqual([])
})

test("Catch up once, Restart during a run: two nights are made up for by one run, and a Workbench that was cut off starts none again", async ({ computer, products, start, startup }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, work: "held" })
  const { mentat: { runner } } = products
  const first = await linkerRunsHere(products, start, 600)
  await leave(first.app)
  // Its helper would start a Workbench that reaches no fake product.
  await startup.signOut()
  reach(products, ONE_O_CLOCK + 31 * HOUR_MS, 0)

  const second = await startAgain(products, start)
  await expect(stateOf(second.window)).toHaveText(/^Running since/, { timeout: 60_000 })
  const missed = ["Scheduled", "Missed", "Computer was not available"]
  await expect.poll(() => told(runner)).toEqual([missed, missed, ["CatchUp", "Running", undefined]])
  expect(runner.starts.map(({ isCovered }) => isCovered)).toEqual([true, true, undefined])
  await expect.poll(async () => (await computer.work("claude")).length).toBe(1)

  await startup.signOut()
  // A power cut takes the agent along.
  await stopTree(second.app.process())
  const third = await startAgain(products, start)
  await expect.poll(() => told(runner).slice(2), { timeout: 60_000 }).toEqual([["CatchUp", "Failed", `Workbench stopped during the run on ${hostname()}.`]])
  await expect(stateOf(third.window)).toHaveText("On")
  await expect(rowOf(third.window, LINKER_LABEL)).toContainText(`Failed ${shown(runner.starts[2]?.at ?? "")}: Workbench stopped during the run on ${hostname()}.`)
  expect(await computer.work("claude")).toHaveLength(1)
})

test("A lost answer, The agent can't work: the product lists one start, which failed with the agent's own reason, and nothing starts again", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, work: "done" })
  const { window } = await linkerRunsHere(products, start, 20)
  const { mentat: { runner, calls } } = products
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: false })
  runner.losesAnswer = /starts$/
  const row = rowOf(window, LINKER_LABEL)
  await expect(row).toContainText("Claude Code is signed out.", { timeout: 60_000 })
  expect(calls.filter(({ url }) => url.endsWith("/starts"))).toHaveLength(2)
  expect(told(runner)).toEqual([["Scheduled", "Failed", "Claude Code is signed out."]])
  await expect(row).toContainText(`Failed ${shown(runner.starts[0]?.at ?? "")}: Claude Code is signed out.`)
  await expect(stateOf(window)).toHaveText("On")
  await window.screenshot({ path: "artifacts/screens/routine-failed.png" })
  // The page asks again, and so does the runner. The time is taken.
  await window.getByRole("button", { name: "Settings" }).click()
  await openRoutines(window)
  await expect(row).toContainText("Next")
  expect(runner.starts).toHaveLength(1)
  expect(await computer.work("claude")).toEqual([])
})
