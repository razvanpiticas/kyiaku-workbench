import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { ElectronApplication } from "@playwright/test"
import { BACKGROUND_SWITCH } from "@workbench/contracts"

import { WakeFile } from "../../apps/desktop/src/infrastructure/routines/wake-file.ts"
import { HelperFolder } from "../../apps/helper/src/infrastructure/helper-folder.ts"
import { turnOn } from "../e2e/routines.ts"
import { closeWindow, DESKTOP, expect, leave, test as base } from "../e2e/workbench.ts"
import type { Computer } from "../fixtures/computer.ts"
import { Startup } from "../fixtures/startup.ts"

/** The helper looks every 30 seconds, and a busy computer takes a while to start Workbench. */
const WAKE_MS = 60_000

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

/** Plans a start the way Workbench does before it ends. */
async function planWake(computer: Computer, at: Date): Promise<string> {
  const folder = new HelperFolder(computer.data)
  await new WakeFile(folder).set(at)
  return folder.wakeFile
}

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
