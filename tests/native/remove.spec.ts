import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"

import { HelperFolder } from "../../apps/helper/src/infrastructure/helper-folder.ts"
import { turnOn } from "../e2e/routines.ts"
import { leave } from "../e2e/workbench.ts"
import { Computer } from "../fixtures/computer.ts"
import { Startup } from "../fixtures/startup.ts"
import { cleanUp, endPrograms, install, installedFolder, installedProgram, NativeWindow, openInstalled, powershell, removeSilently, running, startAs, tasksNamed } from "./windows.ts"

const SCREENS = resolve("artifacts/screens")
const ENTRY = currentChannel.startupEntry
const INDEPENDENT = `${ENTRY}.independent`
const TASKS = tasksNamed(ENTRY, INDEPENDENT)

test.skip(process.platform !== "win32", "Windows uninstaller")

let computer: Computer
test.beforeEach(async () => {
  await mkdir(SCREENS, { recursive: true })
  computer = await Computer.create()
  await install(computer)
})
test.afterEach(async () => {
  await new Startup(computer).clear()
  await powershell(`${TASKS} | Unregister-ScheduledTask -Confirm:$false`)
  await cleanUp(computer)
})

test("#39 removing Workbench takes its helper and startup entry, and nothing else", async () => {
  // The login task the helper owns, and one that belongs to something else.
  await registerAtLogin(ENTRY)
  await registerAtLogin(INDEPENDENT)
  await computer.install("claude", { version: "2.1.352", signedIn: true })
  const credentials = join(computer.home, ".claude", ".credentials.json")
  const plugin = join(computer.home, ".codex", "plugins", "independent.json")
  await writeFile(credentials, "{}")
  await mkdir(join(computer.home, ".codex", "plugins"), { recursive: true })
  await writeFile(plugin, "{}")
  expect(await readdir(installedFolder(computer))).toContain("Workbench Test.exe")
  expect(await registered()).toEqual([ENTRY, INDEPENDENT])

  startAs(computer, join(installedFolder(computer), "Uninstall Workbench Test.exe"))
  const uninstall = NativeWindow.uninstaller(computer)
  expect(await uninstall.read("Uninstall Workbench Test")).toContain("background helper")
  await uninstall.save(join(SCREENS, "win-uninstall.png"))
  await uninstall.press("Uninstall")
  await uninstall.read("Finish")
  await uninstall.press("Finish")

  await expect.poll(() => existsSync(installedFolder(computer))).toBe(false)
  expect(await registered()).toEqual([INDEPENDENT])
  expect(await installedProgram(computer)).toBe("")
  expect(await shortcuts()).toEqual([])
  expect(existsSync(credentials)).toBe(true)
  expect(existsSync(plugin)).toBe(true)
})

test("#39 removing Workbench ends a running helper without asking to close anything", async () => {
  const { app, window } = await openInstalled(computer)
  await turnOn(window)
  await leave(app)
  const startup = new Startup(computer)
  expect(await startup.entries()).toEqual([{ name: ENTRY, command: expect.stringContaining(installedFolder(computer)) }])
  expect(await startup.helpers()).toHaveLength(1)

  startAs(computer, join(installedFolder(computer), "Uninstall Workbench Test.exe"))
  const uninstall = NativeWindow.uninstaller(computer)
  await uninstall.read("Uninstall Workbench Test")
  // Until the member confirms, the helper stays.
  expect(await startup.helpers()).toHaveLength(1)
  await uninstall.press("Uninstall")
  await uninstall.read("Finish")
  await uninstall.save(join(SCREENS, "win-uninstalled-with-helper.png"))
  await uninstall.press("Finish")
  await expect.poll(() => existsSync(installedFolder(computer))).toBe(false)
  expect(await startup.helpers()).toEqual([])
  expect(await running(installedFolder(computer))).toBe("")
  expect(await registered()).toEqual([])
})

test("#39 cancelling the removal keeps everything", async () => {
  await registerAtLogin(ENTRY)
  startAs(computer, join(installedFolder(computer), "Uninstall Workbench Test.exe"))
  const uninstall = NativeWindow.uninstaller(computer)
  await uninstall.read("Uninstall Workbench Test")
  await uninstall.press("Cancel")
  await expect.poll(() => readdir(installedFolder(computer))).toContain("Workbench Test.exe")
  expect(await registered()).toEqual([ENTRY])
})

test("#39 a removal leaves no files of a program that runs alone", async () => {
  // Neither its window nor the login task leads to this helper.
  await new HelperFolder(computer.data).enrol(randomUUID())
  startAs(computer, join(installedFolder(computer), "Workbench Test.exe"), ["--helper", "run", `--user-data-dir=${computer.data}`])
  await expect.poll(() => new Startup(computer).helpers()).toHaveLength(1)
  await removeSilently(computer)
  expect(await running(installedFolder(computer))).toBe("")
})

test("cleaning up ends an uninstaller that waits on its last page", async () => {
  startAs(computer, join(installedFolder(computer), "Uninstall Workbench Test.exe"))
  const uninstall = NativeWindow.uninstaller(computer)
  await uninstall.press("Uninstall")
  await uninstall.read("Finish")
  expect(await running(computer.temp)).not.toBe("")
  await endPrograms(computer)
  expect(await running(computer.temp)).toBe("")
})

test("#39 a silent removal closes an open Workbench first", async () => {
  await registerAtLogin(ENTRY)
  startAs(computer, join(installedFolder(computer), "Workbench Test.exe"))
  await NativeWindow.workbench(computer).read("Set up later")
  expect(await running(installedFolder(computer))).not.toBe("")

  await removeSilently(computer)
  expect(await running(installedFolder(computer))).toBe("")
  expect(await registered()).toEqual([])
  expect(await shortcuts()).toEqual([])
})

async function registerAtLogin(name: string): Promise<void> {
  await powershell(`
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c exit 0'
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName '${name}' -Action $action -Trigger $trigger -Principal $principal -ErrorAction Stop | Out-Null`)
}

async function registered(): Promise<string[]> {
  const { stdout } = await powershell(`(${TASKS}).TaskName`)
  return stdout.split(/\r?\n/).filter(Boolean).sort()
}

async function shortcuts(): Promise<string[]> {
  return (await readdir(computer.home, { recursive: true })).filter(file => file.endsWith(".lnk"))
}
