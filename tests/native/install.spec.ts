import { copyFile, mkdir, open, readdir, readFile } from "node:fs/promises"
import { hostname } from "node:os"
import { join, resolve } from "node:path"

import { expect, test } from "@playwright/test"
import { currentChannel } from "@workbench/packaging/channel"
import { verifyRelease } from "@workbench/packaging/release"

import { Computer } from "../fixtures/computer.ts"
import { authenticode, cleanUp, forgetInstallation, INSTALLER, installedFolder, NativeWindow, powershell, PROGRAM, registerAtLogin, signerThumbprint, startAs, tasksNamed, trustRoot } from "./windows.ts"

const SCREENS = resolve("artifacts/screens")

test.skip(process.platform !== "win32", "Windows installer")

let computer: Computer
test.beforeEach(async () => {
  await mkdir(SCREENS, { recursive: true })
  computer = await Computer.create()
})
test.afterEach(() => cleanUp(computer))

test("the test installer is signed, and one changed byte is noticed", async () => {
  const manifest: unknown = JSON.parse(await readFile(`${INSTALLER}.release.json`, "utf8"))
  await expect(verifyRelease(manifest, INSTALLER, await trustRoot())).resolves.toMatchObject({ version: "0.1.0", os: "win32", arch: "x64", protocol: 1 })
  const thumbprint = await signerThumbprint()
  expect(await authenticode(INSTALLER)).toEqual({ status: "UnknownError", thumbprint })

  const changed = join(computer.data, "changed.exe")
  await copyFile(INSTALLER, changed)
  const file = await open(changed, "r+")
  await file.write(Buffer.from([0xff]), 0, 1, 5_000_000)
  await file.close()
  expect((await authenticode(changed)).status).toBe("HashMismatch")
  await expect(verifyRelease(manifest, changed, await trustRoot())).rejects.toThrow("doesn't match")
})

test("#1 the signed installer opens setup when it finishes", async () => {
  await forgetInstallation(computer)
  const tasksBefore = await startupEntries()
  startAs(computer, INSTALLER)
  const setup = NativeWindow.setup()
  expect(await setup.read("Run Workbench Test")).toContain("Workbench Test has been installed")
  await setup.save(join(SCREENS, "win-installer-finish.png"))
  // The other specs start a copy of the packaged program, which has to be what the installer leaves.
  const files = async (folder: string) => (await readdir(folder, { recursive: true })).sort()
  expect((await files(installedFolder(computer))).filter(file => !file.startsWith("Uninstall "))).toEqual(await files(PROGRAM))
  await setup.press("Finish")

  const workbench = NativeWindow.workbench(computer)
  await workbench.read("Set up your workspace")
  await expect.poll(() => workbench.read("Set up later"), { timeout: 120_000 }).toContain("InstalledEnable")
  const screen = await workbench.read("Set up later")
  for (const text of [hostname(), "Claude CodeMissingInstall", "CodexMissingInstall", "last30daysMissingInstall", "TregDisconnectedConnect", "Background routines0.1.0InstalledEnable", "4 GB of memory", "Python 3.12 or later", "a Treg account"]) {
    expect(screen).toContain(text)
  }
  await workbench.save(join(SCREENS, "win-first-launch.png"))
  // Installing and opening Workbench registered nothing to run at login.
  expect(await startupEntries()).toEqual(tasksBefore)
  expect((await authenticode(join(installedFolder(computer), "Workbench Test.exe"))).thumbprint).toBe(await signerThumbprint())
  await workbench.close()
})

test("startup entries of a copy run from source aren't the installed Workbench's", async () => {
  const source = `${currentChannel.startupEntry}.source-native-test`
  const before = await startupEntries()
  await registerAtLogin(source)
  try {
    expect(await startupEntries()).toBe(before)
  } finally {
    await powershell(`Unregister-ScheduledTask -TaskName '${source}' -Confirm:$false`)
  }
})

async function startupEntries(): Promise<string> {
  const { stdout } = await powershell(
    `(${tasksNamed(currentChannel.startupEntry)}).TaskName; (Get-Item HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run).Property -like '*workbench*'`)
  return stdout
}
