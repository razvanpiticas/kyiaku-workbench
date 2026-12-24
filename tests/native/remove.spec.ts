import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"

import { endProgramsIn } from "../../apps/desktop/src/infrastructure/running-programs.ts"
import { HelperFolder } from "../../apps/helper/src/infrastructure/helper-folder.ts"
import { turnOn } from "../e2e/routines.ts"
import { leave } from "../e2e/workbench.ts"
import { Computer } from "../fixtures/computer.ts"
import { Startup } from "../fixtures/startup.ts"
import { cleanUp, endPrograms, install, installedFolder, installedProgram, linkProgram, NativeWindow, openInstalled, powershell, registerAtLogin, removeSilently, running, startAs, tasksNamed } from "./windows.ts"

const SCREENS = resolve("artifacts/screens")
const ENTRY = currentChannel.startupEntry
const INDEPENDENT = `${ENTRY}.independent`
const TASKS = tasksNamed(ENTRY, INDEPENDENT)

test.skip(process.platform !== "win32", "Windows uninstaller")

let computer: Computer
test.beforeEach(async () => {
  await mkdir(SCREENS, { recursive: true })
  // PowerShell reads an apostrophe as the end of a text.
  computer = await Computer.create("O'Brien")
  await install(computer)
})
test.afterEach(async () => {
  await new Startup(computer).clear()
  await powershell(`${TASKS} | Unregister-ScheduledTask -Confirm:$false`)
  await cleanUp(computer)
})

test("#39 removing Workbench takes its helper, startup entry and video tools, and nothing else", async () => {
  // Where Windows keeps the data of a program that was started without a folder of the test's own.
  const video = join(computer.home, "AppData", "Roaming", "Workbench Test", "video")
  const [tools, cache, unfinished, habits] = [join(video, "tools", "1.0.0"), join(video, "cache", "1"), join(video, "exports", "1"), join(video, "habits.json")]
  for (const folder of [tools, cache, unfinished]) await mkdir(folder, { recursive: true })
  for (const file of [join(tools, "ffmpeg.exe"), join(cache, "copy.mp4"), habits]) await writeFile(file, "")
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
  expect(await readdir(video)).toEqual(["habits.json"])
})

test("#39 removing Workbench ends a running helper without asking to close anything", async () => {
  const { app, window } = await openInstalled(computer)
  await turnOn(window)
  await leave(app)
  const startup = new Startup(computer)
  expect(await startup.entries()).toEqual([{ name: ENTRY, command: expect.stringContaining(installedFolder(computer)) }])
  expect(await startup.helpers()).toHaveLength(1)
  expect(await linkProgram()).toContain(installedFolder(computer))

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
  expect(await linkProgram()).toBe("")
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

test("#39 a removal ends a Workbench that runs a routine without its window, and the routine's agent with it", async () => {
  // It would end by itself, because nothing is due. A shell in its folder stands in for it, and what the shell runs for the agent.
  const [folder, system] = [installedFolder(computer), join(process.env["SystemRoot"] ?? "C:\\Windows", "System32")]
  await copyFile(join(system, "cmd.exe"), join(folder, "at-work.exe"))
  await copyFile(join(system, "PING.EXE"), join(computer.temp, "agent.exe"))
  startAs(computer, join(folder, "at-work.exe"), ["/d", "/c", join(computer.temp, "agent.exe"), "-n", "600", "127.0.0.1", "&", "rem", "--background"])
  // The real one ends at the same moment, when Windows may still hold its file.
  startAs(computer, join(folder, "Workbench Test.exe"), ["--background", `--user-data-dir=${computer.data}`])
  await expect.poll(() => running(computer.temp)).toBe("agent.exe")
  await removeSilently(computer)
  expect(await running(folder)).toBe("")
  expect(await running(computer.temp)).toBe("")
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

test("#39 a silent removal closes an open Workbench first, leaves the other channel's alone, and takes the installer's own copy", async () => {
  await registerAtLogin(ENTRY)
  // Every channel's folder starts with the name of the production one, as this one does with the tested one's.
  const other = `${installedFolder(computer)} Other`
  await mkdir(other)
  await copyFile(join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "PING.EXE"), join(other, "other.exe"))
  startAs(computer, join(other, "other.exe"), ["-n", "600", "127.0.0.1"])
  await expect.poll(() => running(other)).toBe("other.exe")
  const copy = join(computer.home, "AppData", "Local", `${currentChannel.executable}-updater`)
  expect(await readdir(copy)).toEqual(["installer.exe"])
  startAs(computer, join(installedFolder(computer), "Workbench Test.exe"))
  await NativeWindow.workbench(computer).read("Set up later")
  expect(await running(installedFolder(computer))).not.toBe("")

  await removeSilently(computer)
  expect(await running(installedFolder(computer))).toBe("")
  expect(await running(other)).toBe("other.exe")
  await endProgramsIn(other)
  expect(existsSync(copy)).toBe(false)
  expect(await registered()).toEqual([])
  expect(await shortcuts()).toEqual([])
})

async function registered(): Promise<string[]> {
  const { stdout } = await powershell(`(${TASKS}).TaskName`)
  return stdout.split(/\r?\n/).filter(Boolean).sort()
}

async function shortcuts(): Promise<string[]> {
  return (await readdir(computer.home, { recursive: true })).filter(file => file.endsWith(".lnk"))
}
