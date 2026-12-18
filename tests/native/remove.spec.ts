import { existsSync } from "node:fs"
import { mkdir, readdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"

import { Computer } from "../fixtures/computer.ts"
import { INSTALLER, installedFolder, installedProgram, NativeWindow, powershell, removeSilently, runAs, startAs } from "./windows.ts"

const SCREENS = resolve("artifacts/screens")
const ENTRY = currentChannel.startupEntry
const INDEPENDENT = `${ENTRY}.independent`

test.skip(process.platform !== "win32", "Windows uninstaller")

let computer: Computer
test.beforeEach(async () => {
  await mkdir(SCREENS, { recursive: true })
  computer = await Computer.create()
  await runAs(computer, INSTALLER, ["/S"])
})
test.afterEach(async () => {
  await powershell(`Get-ScheduledTask -TaskName '${ENTRY}*' -ErrorAction Ignore | Unregister-ScheduledTask -Confirm:$false`)
  await removeSilently(computer)
  await computer.dispose()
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
  const uninstall = new NativeWindow("Workbench Test Uninstall")
  expect(await uninstall.read("Uninstall Workbench Test")).toContain("background helper")
  await uninstall.save(join(SCREENS, "win-uninstall.png"))
  await uninstall.press("Uninstall")
  await uninstall.read("Finish")
  await uninstall.press("Finish")

  await expect.poll(() => existsSync(installedFolder(computer)), { timeout: 30_000 }).toBe(false)
  expect(await registered()).toEqual([INDEPENDENT])
  expect(await installedProgram()).toBe("")
  expect(await shortcuts()).toEqual([])
  expect(existsSync(credentials)).toBe(true)
  expect(existsSync(plugin)).toBe(true)
})

test("#39 cancelling the removal keeps everything", async () => {
  await registerAtLogin(ENTRY)
  startAs(computer, join(installedFolder(computer), "Uninstall Workbench Test.exe"))
  const uninstall = new NativeWindow("Workbench Test Uninstall")
  await uninstall.read("Uninstall Workbench Test")
  await uninstall.press("Cancel")
  await expect.poll(() => readdir(installedFolder(computer))).toContain("Workbench Test.exe")
  expect(await registered()).toEqual([ENTRY])
})

test("#39 a silent removal closes an open Workbench first", async () => {
  await registerAtLogin(ENTRY)
  startAs(computer, join(installedFolder(computer), "Workbench Test.exe"))
  await new NativeWindow("Workbench").read("Set up later")
  expect(await running()).not.toBe("")

  await removeSilently(computer)
  expect(await running()).toBe("")
  expect(await registered()).toEqual([])
  expect(await shortcuts()).toEqual([])
})

/** Programs started from the installed folder. */
async function running(): Promise<string> {
  const { stdout } = await powershell(
    "(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:FOLDER) }).Name",
    { FOLDER: installedFolder(computer) })
  return stdout.trim()
}

async function registerAtLogin(name: string): Promise<void> {
  await powershell(`
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c exit 0'
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName '${name}' -Action $action -Trigger $trigger -Principal $principal -ErrorAction Stop | Out-Null`)
}

async function registered(): Promise<string[]> {
  const { stdout } = await powershell(`(Get-ScheduledTask -TaskName '${ENTRY}*' -ErrorAction Ignore).TaskName`)
  return stdout.split(/\r?\n/).filter(Boolean).sort()
}

async function shortcuts(): Promise<string[]> {
  return (await readdir(computer.home, { recursive: true })).filter(file => file.endsWith(".lnk"))
}
