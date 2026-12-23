import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import type { ElectronApplication } from "@playwright/test"
import { BACKGROUND_SWITCH } from "@workbench/contracts"

import { AGENTS, openSite, type TestAgent } from "../e2e/agent-session.ts"
import { openRoutines, routineList, turnOn } from "../e2e/routines.ts"
import { closeWindow, DESKTOP, expect, leave, test as base, type Products, type Workbench } from "../e2e/workbench.ts"
import type { Computer } from "../fixtures/computer.ts"
import type { FakeStart } from "../fixtures/product-runner.ts"
import { Startup } from "../fixtures/startup.ts"
import { planWake, startHelper, WAKE_MS } from "./background.ts"

/** Entries and helpers of a test are real. They carry its own data folder in their name and go when it ends. */
const test = base.extend<{ startup: Startup }>({
  startup: async ({ computer }, use) => {
    const startup = new Startup(computer)
    await use(startup)
    await startup.clear()
  },
})

/** How many windows the program has, and how many pages, those of the sites included. */
function shown(app: ElectronApplication): Promise<{ windows: number, pages: number }> {
  return app.evaluate(({ BrowserWindow, webContents }) => ({ windows: BrowserWindow.getAllWindows().length, pages: webContents.getAllWebContents().length }))
}

test.describe("while a Workbench without a window is at work", () => {
  test.use({ before: join(import.meta.dirname, "..", "fixtures", "held-check.mjs") })

  test("opening Workbench opens its window in the same process, which goes on after that until its work is done", async ({ computer, launch, products }) => {
    const ends = join(computer.temp, "check-ends")
    const app = await launch({ CHECK_ENDS: ends }, [BACKGROUND_SWITCH])
    const program = app.process()
    const file = await app.evaluate(() => process.execPath)
    /** Another start of the program for the same member, as a shortcut or the helper makes it. */
    const startAgain = async (...args: string[]) =>
      once(spawn(file, [DESKTOP, `--user-data-dir=${computer.data}`, ...args], { env: { ...computer.env }, stdio: "ignore" }), "exit")
    expect(await shown(app)).toEqual({ windows: 0, pages: 0 })
    await products.serve(app, "mentat")

    for (let opening = 1; opening <= 2; opening += 1) {
      const opened = app.waitForEvent("window", { predicate: page => page.url().startsWith("app:") })
      expect(await startAgain()).toEqual([0, null])
      const window = await opened
      // The page got the whole state through the bridge, also the second time.
      const setup = window.getByRole("button", { name: "Set up later" })
      if (opening === 1) await setup.click()
      await expect(window.getByRole("button", { name: "Mentat", exact: true })).toBeVisible()
      await expect.poll(() => shown(app)).toEqual({ windows: 1, pages: 2 })
      expect(await startAgain(BACKGROUND_SWITCH)).toEqual([0, null])
      expect(await startAgain()).toEqual([0, null])
      expect((await shown(app)).windows).toBe(1)
      await closeWindow(app)
      // The page of the site goes with the window.
      await expect.poll(() => shown(app)).toEqual({ windows: 0, pages: 0 })
      expect(program.exitCode).toBeNull()
    }

    await writeFile(ends, "")
    await expect.poll(() => program.exitCode).toBe(0)
  })
})

test("the helper starts Workbench without its window at the planned time, and that ends by itself", async ({ computer, start, startup }) => {
  const { app, window } = await start()
  await turnOn(window)
  await leave(app)
  const helpers = await startup.helpers()
  expect(helpers).toHaveLength(1)

  const later = await planWake(computer, new Date(Date.now() + 5 * WAKE_MS))
  await new Promise(resolve => setTimeout(resolve, WAKE_MS / 2 + 5000))
  expect(existsSync(later)).toBe(true)
  const wake = await planWake(computer, new Date())
  // Only Workbench takes the plan away, once it saw that no routine runs here.
  await expect.poll(() => existsSync(wake), { timeout: WAKE_MS }).toBe(false)
  await expect.poll(() => startup.background(), { timeout: WAKE_MS }).toEqual([])
  expect(await startup.helpers()).toEqual(helpers)

  // Nothing of it stands in the way of the next window.
  const second = await start()
  await expect(second.window.getByRole("button", { name: "Settings" })).toBeVisible()
  await leave(second.app)
})

const LABEL = "Mentat · Shop · Nightly linker"
const ONE_O_CLOCK = Date.parse("2026-12-22T23:00:00Z")
/** Copies of the real programs, which then work with the account that is signed in on this computer. Each run costs some of its allowance. */
const REAL = { claude: process.env["WORKBENCH_REAL_CLAUDE"], codex: process.env["WORKBENCH_REAL_CODEX"] }

interface Member {
  readonly computer: Computer
  readonly products: Products
  readonly start: () => Promise<Workbench>
  readonly startup: Startup
}

/**
 * The member turns a routine on, closes the window, and it becomes one o'clock. Gives back the start that the product then
 * holds. `real` takes the place of the test's agent once the window is closed, with the variables that lead to its account:
 * in the test's own profile it is signed out, and a routine isn't turned on for such an agent.
 */
async function runAtOneOClock({ computer, products, start, startup }: Member, agent: TestAgent, real?: { readonly program: string, readonly env: Readonly<Record<string, string | undefined>> }): Promise<FakeStart> {
  const { mentat, fuseki } = products
  mentat.routines = [{
    project: "Shop", name: "Nightly linker", schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isEnabled: false,
    instructions: "End the run with Mentat's own tool end_run at once, with the outcome \"Completed\" and the summary \"Everything is in order.\" Do nothing else.",
  }]
  mentat.runner.now = () => new Date("2026-12-22T22:30:00Z")
  const { app, window } = await start()
  const program = await app.evaluate(() => process.execPath)
  await window.getByRole("button", { name: "Set up later" }).click()
  for (const product of ["mentat", "fuseki"] as const) await openSite(products, app, window, product)
  await turnOn(window)
  await window.getByRole("checkbox", { name: `Run ${LABEL} automatically on this computer` }).click()
  const panel = window.getByRole("region", { name: "Run Nightly linker on this computer?" })
  await panel.getByRole("radio", { name: agent.name }).check()
  await panel.getByRole("button", { name: "Turn on" }).click()
  await expect(window.getByRole("checkbox", { name: `Run ${LABEL} automatically on this computer` })).toBeChecked()
  await leave(app)
  await startup.signOut()
  if (real) await computer.provideReal(agent.command, real.program)

  const offset = ONE_O_CLOCK - 45_000 - Date.now()
  mentat.runner.now = () => new Date(Date.now() + offset)
  await startHelper(computer, products, [mentat, fuseki], program, real?.env)
  await planWake(computer, new Date())
  await expect.poll(() => mentat.runner.starts.length, { timeout: 45_000 + 2 * WAKE_MS }).toBe(1)
  const [started] = mentat.runner.starts
  if (!started) throw new Error("The product holds no start")
  expect(started.at.getTime() - ONE_O_CLOCK).toBeLessThan(2 * WAKE_MS)
  expect(started.claim).toMatchObject({ kind: "Scheduled", scheduledForUtc: new Date(ONE_O_CLOCK).toISOString() })
  await expect.poll(() => startup.background()).toHaveLength(1)
  if (process.platform === "win32") {
    const [pid] = await startup.background()
    const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).MainWindowHandle`])
    expect(stdout.trim()).toBe("0")
  }
  return started
}

/** The Workbench that ran it ended by itself, and the next window shows what came of it. */
async function expectResult({ products, start, startup }: Member): Promise<void> {
  await expect.poll(() => startup.background(), { timeout: 2 * WAKE_MS }).toEqual([])
  const { app, window } = await start()
  await products.serve(app, "mentat")
  await openRoutines(window)
  const row = routineList(window).getByRole("listitem", { name: LABEL })
  await expect(row).toContainText("Completed")
  await expect(row.getByRole("button", { name: "Open report" })).toBeVisible()
  await window.screenshot({ path: "artifacts/screens/routine-ran-without-window.png" })
  expect(products.mentat.runner.starts).toHaveLength(1)
}

test("Run with the window closed: at its time the routine runs without a window, and ends with its report", async ({ computer, products, start, startup }) => {
  const [claude] = AGENTS
  await computer.install("claude", { version: claude.version, signedIn: true, work: "held" })
  const member = { computer, products, start, startup }
  const started = await runAtOneOClock(member, claude)
  await expect.poll(async () => (await computer.work("claude")).length).toBe(1)
  expect((await computer.work("claude"))[0]?.prompt).toContain(`runId ${started.runId}`)
  expect(started.state).toBe("Running")
  // Nobody asked the site of its other product before. It has the tools of both, and none that sees a page.
  const { tools = [] } = await computer.ask("claude")
  expect(new Set(tools.map(({ name }) => name.split("_")[0]))).toEqual(new Set(["mentat", "fuseki"]))
  await computer.ask("claude", "mentat_end_run", { request: { runId: started.runId, outcome: "Completed", summary: "Twelve links typed." } })
  await computer.release("claude")
  await expectResult(member)
})

for (const agent of AGENTS) {
  test(`Run with the window closed: the real ${agent.name} does the work and files its report`, async ({ computer, products, start, startup }) => {
    const program = REAL[agent.command]
    test.skip(process.platform !== "win32" || program === undefined, `Name a copy in WORKBENCH_REAL_${agent.command.toUpperCase()}`)
    await computer.install(agent.command, { version: agent.version, signedIn: true })
    const member = { computer, products, start, startup }
    // The account of this computer stays where it is: the agent finds its own profile, as it does for the member.
    const started = await runAtOneOClock(member, agent, {
      program: program ?? "",
      env: { USERPROFILE: homedir(), HOME: homedir(), APPDATA: process.env["APPDATA"], LOCALAPPDATA: process.env["LOCALAPPDATA"], CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined },
    })
    await expect.poll(() => ["Claimed", "Running"].includes(started.state), { timeout: 5 * WAKE_MS }).toBe(false)
    expect({ state: started.state, reason: started.reason }).toEqual({ state: "Completed", reason: undefined })
    expect(started.report).toContain("in order")
    await expectResult(member)
  })
}
