import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { _electron, expect, test } from "@playwright/test"

import { helper, openRoutines, turnOn } from "../e2e/routines.ts"
import { leave } from "../e2e/workbench.ts"
import { Startup } from "../fixtures/startup.ts"
import { planWake, WAKE_MS } from "./background.ts"

const PROGRAM = "/opt/Workbench Test/workbench-test"
const member = { home: homedir(), data: join(homedir(), ".config", "Workbench Test"), env: {} }
/** What the member's desktop gives every program it starts. */
const DESKTOP_VARIABLES = Object.fromEntries(["DISPLAY", "XAUTHORITY"].flatMap(name => process.env[name] ? [[name, process.env[name]]] : []))

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

async function open() {
  const app = await _electron.launch({ executablePath: PROGRAM, args: [], chromiumSandbox: true })
  return { app, window: await app.firstWindow() }
}

/** Reads every autostart entry and runs its command, as a desktop does at a sign-in. */
async function signIn(startup: Startup, variables: Readonly<Record<string, string | undefined>>): Promise<number[]> {
  await startup.signOut()
  const session = spawn("dex", ["--autostart", "--environment", "GNOME"], { env: { HOME: homedir(), PATH: "/usr/bin:/bin", ...variables }, stdio: "ignore" })
  expect(await once(session, "exit")).toEqual([0, null])
  await expect.poll(() => startup.helpers()).toHaveLength(1)
  return startup.helpers()
}

test("the helper of the desktop's autostart starts the installed Workbench without its window, and ends once its desktop is gone", async () => {
  test.setTimeout(10 * WAKE_MS)
  const startup = new Startup(member)
  const first = await open()
  await turnOn(first.window)
  await leave(first.app)

  const helpers = await signIn(startup, DESKTOP_VARIABLES)
  const wake = await planWake(member, new Date())
  await expect.poll(() => existsSync(wake), { timeout: WAKE_MS }).toBe(false)
  await expect.poll(() => startup.background(), { timeout: WAKE_MS }).toEqual([])
  expect(await startup.helpers()).toEqual(helpers)

  // A helper that outlived its desktop can start nothing any more. It ends after three attempts, so that the next one can stay.
  await signIn(startup, {})
  await planWake(member, new Date())
  await expect.poll(() => startup.helpers(), { timeout: 4 * WAKE_MS }).toEqual([])
  expect(existsSync(wake)).toBe(true)

  const last = await open()
  await openRoutines(last.window)
  await expect(helper(last.window)).toContainText(/Enabled.*Available/, { timeout: 30_000 })
  await helper(last.window).getByRole("button", { name: "Stop" }).click()
  await expect(helper(last.window)).toContainText(/Disabled.*Unavailable/, { timeout: 30_000 })
  await leave(last.app)
})
