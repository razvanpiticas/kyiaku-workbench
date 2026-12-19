import { spawn } from "node:child_process"
import { once } from "node:events"
import { homedir } from "node:os"
import { join } from "node:path"

import { _electron, expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"

import { CHECK_IN, helper, openRoutines, turnOn } from "../e2e/routines.ts"
import { leave } from "../e2e/workbench.ts"
import { Startup } from "../fixtures/startup.ts"

const PROGRAM = "/opt/Workbench Test/workbench-test"
const shot = (name: string) => `artifacts/screens/linux-routines-${name}.png`

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

async function open() {
  const app = await _electron.launch({ executablePath: PROGRAM, args: [], chromiumSandbox: true })
  return { app, window: await app.firstWindow() }
}

test("#34 to #36 the installed helper stays, comes back through the desktop's autostart and stops", async () => {
  const startup = new Startup({ home: homedir(), data: join(homedir(), ".config", "Workbench Test"), env: {} })
  const first = await open()
  await turnOn(first.window)
  await first.window.screenshot({ path: shot("on") })
  expect(await startup.entries()).toEqual([{ name: `${currentChannel.startupEntry}.desktop`, command: expect.stringContaining(`"${PROGRAM}" "--helper" "run"`) }])
  const before = await startup.helpers()
  expect(before).toHaveLength(1)
  await leave(first.app)
  expect(await startup.helpers()).toEqual(before)

  await startup.signOut()
  await expect.poll(() => startup.helpers()).toEqual([])
  // Reads every autostart entry and runs its command, without a display or a shell profile.
  const session = spawn("dex", ["--autostart", "--environment", "GNOME"], { env: { HOME: homedir(), PATH: "/usr/bin:/bin" }, stdio: "ignore" })
  expect(await once(session, "exit")).toEqual([0, null])
  await expect.poll(() => startup.helpers()).toHaveLength(1)

  const second = await open()
  await openRoutines(second.window)
  await expect(helper(second.window)).toContainText(/Enabled.*Available/)
  await expect(helper(second.window)).toContainText(CHECK_IN)
  await helper(second.window).getByRole("button", { name: "Stop" }).click()
  await expect(helper(second.window)).toContainText(/Disabled.*Unavailable/, { timeout: 30_000 })
  await second.window.screenshot({ path: shot("stopped") })
  expect(await startup.entries()).toEqual([])
  expect(await startup.helpers()).toEqual([])

  // It stays on for the removal of the package, which comes next.
  await turnOn(second.window)
  await leave(second.app)
  expect(await startup.helpers()).toHaveLength(1)
})
