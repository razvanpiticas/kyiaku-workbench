import { execFile } from "node:child_process"
import { join } from "node:path"
import { promisify } from "node:util"

import { _electron } from "@playwright/test"

import { expect, leave, screen, test } from "../e2e/workbench.ts"
import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { INSTALLER, installedFolder, removeSilently, runAs } from "./windows.ts"

test.skip(process.platform !== "win32", "Windows package")

test("#10 the installed Workbench brings its own terminal and closes it cleanly", async ({ computer }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await runAs(computer, INSTALLER, ["/S"])
  try {
    const program = join(installedFolder(computer), "Workbench Test.exe")
    const app = await _electron.launch({ executablePath: program, args: [`--user-data-dir=${computer.data}`], env: { ...computer.env } })
    const window = await app.firstWindow()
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
    await removeSilently(computer)
  }
})

async function children(pid: number): Promise<string> {
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}").Name`])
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
