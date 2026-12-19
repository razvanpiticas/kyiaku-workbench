import { mkdir } from "node:fs/promises"
import { join, resolve } from "node:path"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"

import { CHECK_IN, helper, openRoutines, turnOn } from "../e2e/routines.ts"
import { leave } from "../e2e/workbench.ts"
import { Computer } from "../fixtures/computer.ts"
import { Startup } from "../fixtures/startup.ts"
import { INSTALLER, installedFolder, openInstalled, powershell, removeSilently, runAs } from "./windows.ts"

const SCREENS = resolve("artifacts/screens")

test.skip(process.platform !== "win32", "Windows task")

let computer: Computer
let startup: Startup
test.beforeEach(async () => {
  await mkdir(SCREENS, { recursive: true })
  computer = await Computer.create()
  startup = new Startup(computer)
  await runAs(computer, INSTALLER, ["/S"])
})
test.afterEach(async () => {
  await startup.clear()
  await removeSilently(computer)
  await computer.dispose()
})

test("#34 to #36 the installed helper stays, comes back through its login task and stops", async () => {
  const first = await openInstalled(computer)
  await turnOn(first.window)
  await first.window.screenshot({ path: join(SCREENS, "win-routines-on.png") })
  expect(await startup.entries()).toEqual([{ name: currentChannel.startupEntry, command: expect.stringContaining(join(installedFolder(computer), "Workbench Test.exe")) }])
  // The task belongs to this account's own sign-in, without administrator rights.
  const { stdout } = await powershell(`$t = Get-ScheduledTask -TaskName '${currentChannel.startupEntry}'
    $me = [System.Security.Principal.WindowsIdentity]::GetCurrent()
    $owner = (New-Object System.Security.Principal.NTAccount($t.Triggers[0].UserId)).Translate([System.Security.Principal.SecurityIdentifier])
    "$($t.Triggers.Count) $($t.Triggers[0].CimClass.CimClassName) $($owner -eq $me.User) $($t.Principal.RunLevel)"`)
  expect(stdout.trim()).toBe("1 MSFT_TaskLogonTrigger True Limited")

  const before = await startup.helpers()
  expect(before).toHaveLength(1)
  await leave(first.app)
  expect(await startup.helpers()).toEqual(before)

  await startup.signOut()
  await expect.poll(() => startup.helpers()).toEqual([])
  await startup.signIn()
  await expect.poll(() => startup.helpers()).toHaveLength(1)

  const second = await openInstalled(computer)
  await openRoutines(second.window)
  await expect(helper(second.window)).toContainText(/Enabled.*Available/)
  await expect(helper(second.window)).toContainText(CHECK_IN)
  await helper(second.window).getByRole("button", { name: "Stop" }).click()
  await expect(helper(second.window)).toContainText(/Disabled.*Unavailable/, { timeout: 30_000 })
  await second.window.screenshot({ path: join(SCREENS, "win-routines-stopped.png") })
  expect(await startup.entries()).toEqual([])
  expect(await startup.helpers()).toEqual([])
  await leave(second.app)
})
