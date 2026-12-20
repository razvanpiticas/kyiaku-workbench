import { test } from "@playwright/test"

import { expect, leave, screen } from "../e2e/workbench.ts"
import { Computer } from "../fixtures/computer.ts"
import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { cleanUp, install, openInstalled, powershell } from "./windows.ts"

test.skip(process.platform !== "win32", "Windows package")

test("#10 the installed Workbench brings its own terminal and closes it cleanly", async () => {
  const computer = await Computer.create()
  try {
    await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
    await install(computer)
    const { app, window } = await openInstalled(computer)
    await window.getByRole("button", { name: "Continue" }).click()
    await expect(screen(window, "Claude Code terminal")).toContainText(`Claude Code ${CLAUDE_VERSION}`)
    await window.keyboard.type("hello\r")
    await expect(screen(window, "Claude Code terminal")).toContainText("you said hello")
    // The installed program is also the link between the agent and the window.
    const answer = await computer.ask("claude", "current_view")
    expect(answer).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("No product page is on screen") }] })
    expect(await children(await app.evaluate(() => process.pid))).toContain("OpenConsole.exe")
    await window.screenshot({ path: "artifacts/screens/win-installed-session.png" })
    const session = await computer.session("claude")
    await leave(app)
    await expect.poll(() => running(session)).toBe(false)
  } finally {
    await cleanUp(computer)
  }
})

async function children(pid: number): Promise<string> {
  const { stdout } = await powershell(`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}").Name`)
  return stdout
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
