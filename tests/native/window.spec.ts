import { spawn } from "node:child_process"
import { once } from "node:events"
import { dirname, join } from "node:path"

import { expect, test } from "@playwright/test"

import { NativeWindow, powershell, POWERSHELL } from "./windows.ts"

test.skip(process.platform !== "win32", "Windows only")

test("looking for a window passes over the ones that close at that moment", async () => {
  const passing = spawn(POWERSHELL, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dirname, "passing-windows.ps1")], { stdio: ["ignore", "pipe", "inherit"] })
  try {
    await once(passing.stdout, "data")
    passing.stdout.resume()
    // Nothing has this title, so the search looks at every window again and again until its time is up.
    await expect(new NativeWindow("No such window", dirname(POWERSHELL), 15).read("")).rejects.toThrow("No window named No such window")
    expect(passing.exitCode).toBeNull()
  } finally {
    passing.kill()
  }
})

test("a press reaches a dialog that is not the active window", async () => {
  const dialog = spawn(POWERSHELL, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dirname, "inactive-dialog.ps1")], { stdio: ["ignore", "pipe", "inherit"] })
  try {
    await once(dialog.stdout, "data")
    const window = new NativeWindow("Inactive dialog", dirname(POWERSHELL), 15)
    expect(await window.read("Go on")).toContain("Waiting")
    await window.press("Go on")
    await window.read("Done")
  } finally {
    dialog.kill()
  }
})

test("a look that fails is repeated, and only its last problem is told when the time is up", async () => {
  const script = join(import.meta.dirname, "wait-for.ps1")
  const { stdout } = await powershell(`$ErrorActionPreference = 'Stop'; . $env:SCRIPT; $script:looks = 0
    Wait-For (Get-Date).AddSeconds(20) 'window' { $script:looks++; if ($script:looks -lt 3) { throw 'Catastrophic failure' }; "found at look $script:looks" }`, { SCRIPT: script })
  expect(stdout.trim()).toBe("found at look 3")
  await expect(powershell(". $env:SCRIPT; Wait-For (Get-Date).AddSeconds(1) 'window' { throw 'Catastrophic failure' }", { SCRIPT: script }))
    .rejects.toThrow("No window: Catastrophic failure")
})
