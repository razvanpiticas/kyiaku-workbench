import { spawn } from "node:child_process"
import { once } from "node:events"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import type { Computer } from "../fixtures/computer.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"
import { closeWindow, columnsOf, DESKTOP, expect, expectToFit, leave, pointAt, recordBrowser, resize, row, screen, siteOf, slotOf, test, views } from "./workbench.ts"

const shot = (name: string) => `artifacts/screens/${name}.png`
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Waits until a held check of the agent runs, or until none is left. */
const held = (computer: Computer, command: "claude" | "codex", running: boolean) =>
  expect.poll(async () => (await computer.held(command)).some(alive)).toBe(running)

test("#11 setup can wait: Workspace offers the products, no agent starts and progress is kept", async ({ computer, start }) => {
  await computer.install("claude", { version: "2.1.352", signedIn: true })
  const first = await start()
  await expect(row(first.window, "claude-code")).toContainText(/member@example\.test.*Ready/)
  await first.window.getByRole("button", { name: "Set up later" }).click()

  await expect(first.window.getByRole("group", { name: "Products" }).getByRole("button")).toHaveText(["Mentat", "Fuseki", "Benevox"])
  await expect(first.window.getByRole("heading", { name: "Choose an agent" })).toBeVisible()
  await expect(first.window.getByText("No agent running")).toBeVisible()
  expect(await computer.settings()).toMatchObject({ setup: "deferred" })
  await first.window.screenshot({ path: "artifacts/screens/workspace-deferred.png" })
  await first.app.close()

  const second = await start()
  await expect(second.window.getByRole("heading", { name: "Choose an agent" })).toBeVisible()
  await second.window.getByRole("button", { name: "Agents and tools" }).click()
  await expect(row(second.window, "claude-code")).toContainText(/2\.1\.352.*Ready/)
  await second.window.getByRole("button", { name: "Back to Workspace" }).click()
  await expect(second.window.getByRole("heading", { name: "Choose an agent" })).toBeVisible()
  // Only read-only checks ever ran.
  expect(new Set(await computer.calls("claude"))).toEqual(new Set([
    "claude --version", "claude auth status --json", "claude plugin list --json", "claude mcp get treg",
  ]))
})

for (const { tool, command, name, version, profile } of [
  { tool: "claude-code", command: "claude", name: "Claude Code", version: CLAUDE_VERSION, profile: ".claude" },
  { tool: "codex", command: "codex", name: "Codex", version: CODEX_VERSION, profile: ".codex" },
] as const) {
  test(`#10 Continue opens ${name} in a real terminal once it is ready`, async ({ computer, start }) => {
    await computer.install(command, { version })
    const { app, window } = await start()
    await window.getByRole("radio", { name }).click()
    const proceed = window.getByRole("button", { name: "Continue" })
    await expect(row(window, tool)).toContainText(/Installed.*Sign in/)
    await expect(proceed).toBeDisabled()
    await window.screenshot({ path: shot(`continue-waits-${tool}`) })

    await computer.install(command, { version, signedIn: true })
    await window.getByRole("button", { name: "Set up later" }).click()
    await window.getByRole("button", { name: "Settings" }).click()
    await proceed.click()
    const terminal = screen(window, `${name} terminal`)
    await expect(terminal).toContainText(`${name} ${version}`)
    await expect(terminal).toContainText("terminal xterm-256color")
    // Lines wrap where the pane ends.
    await expect.poll(async () => (await terminal.innerText()).replaceAll("\n", "")).toContain(join(computer.home, profile))
    await expect.poll(async () => (await terminal.innerText()).replaceAll("\n", "")).toContain(join(computer.data, "workspace"))
    await expect(window.locator(".status [role=status]")).toHaveText(`${name} ready`)
    await expect(window.getByRole("button", { name: "Mentat", exact: true })).toBeVisible()
    expect(await computer.settings()).toMatchObject({ setup: "continued", selected: { agent: tool } })

    // The terminal has the keyboard from the start.
    await window.keyboard.type("hello\r")
    await expect(terminal).toContainText("you said hello")
    await window.screenshot({ path: shot(`session-${tool}`) })

    // Looking at Settings neither ends nor restarts it.
    const pid = await computer.session(command)
    await window.getByRole("button", { name: "Settings" }).click()
    await window.getByRole("button", { name: "Continue" }).click()
    await expect(terminal).toContainText("you said hello")
    expect(await computer.session(command)).toBe(pid)

    await window.keyboard.type("exit 3\r")
    await expect(window.getByRole("heading", { name: "Session ended" })).toBeVisible()
    await expect(window.getByText(`${name} stopped with code 3.`)).toBeVisible()
    await expect(terminal).toContainText("you said hello")
    await window.screenshot({ path: shot(`session-ended-${tool}`) })
    await window.getByRole("button", { name: "Start session" }).click()
    await expect(window.locator(".status [role=status]")).toHaveText(`${name} ready`)
    await expect(terminal).not.toContainText("you said hello")
    await expect(terminal).toContainText(`${name} ${version}`)

    // Closing Workbench ends the agent it started.
    const last = await computer.session(command)
    expect(alive(last)).toBe(true)
    await leave(app)
    await expect.poll(() => alive(last)).toBe(false)
  })
}

test("#10 an agent that signed out in the meantime doesn't start, and the running one stays", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
  const { window } = await start()
  await expect(window.getByRole("button", { name: "Continue" })).toBeEnabled()
  await computer.install("claude", { version: CLAUDE_VERSION })
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(window.getByRole("alert")).toHaveText("Claude Code is signed out.")
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  expect(await computer.settings()).toMatchObject({ setup: "new" })
  // The row shows what the refusal rests on, and its next step.
  await expect(row(window, "claude-code")).toContainText(/^Claude Code2\.1\.352InstalledSign in/)
  await expect(row(window, "claude-code").getByRole("button", { name: "Sign in" })).toBeEnabled()
  await expect(window.getByRole("button", { name: "Continue" })).toBeDisabled()
  await window.screenshot({ path: shot("continue-refused") })

  await window.getByRole("radio", { name: "Codex" }).click()
  await expect(window.getByRole("region", { name: "Console" }).getByRole("alert")).toBeHidden()
  await window.getByRole("button", { name: "Continue" }).click()
  const codex = screen(window, "Codex terminal")
  await expect(codex).toContainText("Codex 0.179.0")
  const pid = await computer.session("codex")
  await window.getByRole("button", { name: "Choose agent" }).click()
  await expect(window.getByText("Switching agents ends this session.")).toBeVisible()
  await window.screenshot({ path: shot("agent-menu"), animations: "disabled" })
  await window.keyboard.press("Escape")
  await expect(window.getByText("Switching agents ends this session.")).toBeHidden()
  await expect(window.getByRole("button", { name: "Choose agent" })).toBeFocused()

  await window.getByRole("button", { name: "Choose agent" }).click()
  await window.getByRole("button", { name: "Claude Code", exact: true }).click()
  await expect(window.getByRole("region", { name: "Console" }).getByRole("alert")).toContainText("Claude Code is signed out.")
  await window.screenshot({ path: shot("switch-refused") })
  await expect(codex).toContainText("Codex 0.179.0")
  expect(alive(pid)).toBe(true)

  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await window.getByRole("button", { name: "Choose agent" }).click()
  await window.getByRole("button", { name: "Claude Code", exact: true }).click()
  await expect(screen(window, "Claude Code terminal")).toContainText("Claude Code 2.1.352")
  await expect.poll(() => alive(pid)).toBe(false)
})

test("#10 an agent that was removed in the meantime offers Install", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
  const { window } = await start()
  await window.getByRole("radio", { name: "Codex" }).click()
  await expect(window.getByRole("button", { name: "Continue" })).toBeEnabled()
  // The tools in Codex's profile are read with Codex itself.
  await expect(window.getByRole("heading", { name: "Optional tools for Codex" })).toBeVisible()
  for (const tool of ["last30days", "treg"]) await expect(row(window, tool)).toContainText(/Missing|Disconnected/)
  await computer.uninstall("codex")
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(window.getByRole("alert")).toHaveText("Codex isn't installed any more.")
  await expect(row(window, "codex")).toContainText("Missing")
  await expect(row(window, "codex").getByRole("button", { name: "Install" })).toBeVisible()
  await expect(window.getByRole("button", { name: "Continue" })).toBeDisabled()
})

test("#10 Continue works while Settings checks a ready agent again", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { window } = await start()
  const proceed = window.getByRole("button", { name: "Continue" })
  await expect(proceed).toBeEnabled()
  await window.getByRole("button", { name: "Set up later" }).click()
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, holds: true })
  await window.getByRole("button", { name: "Settings" }).click()
  await held(computer, "claude", true)
  await expect(row(window, "claude-code")).toContainText("Checking…")
  // A button that turns off under the member's press does nothing and doesn't say why.
  await expect(proceed).toBeEnabled()
  await proceed.click()
  await expect(window.getByRole("button", { name: "Starting…" })).toBeVisible()
  await computer.release("claude")
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
})

test("#10 a new check that finds the agent signed out turns Continue off", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { window } = await start()
  const proceed = window.getByRole("button", { name: "Continue" })
  await expect(proceed).toBeEnabled()
  await window.getByRole("button", { name: "Set up later" }).click()
  await computer.install("claude", { version: CLAUDE_VERSION })
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(row(window, "claude-code").getByRole("button", { name: "Sign in" })).toBeVisible()
  await expect(proceed).toBeDisabled()
})

test("#11 Set up later gives up a start that is still being checked", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start()
  await expect(window.getByRole("button", { name: "Continue" })).toBeEnabled()
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, holds: true })
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(window.getByRole("button", { name: "Starting…" })).toBeVisible()
  await held(computer, "claude", true)
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.getByRole("heading", { name: "Choose an agent" })).toBeVisible()
  await expect(window.locator(".status [role=status]")).toHaveText("No agent running")
  await window.screenshot({ path: shot("later-while-starting") })
  await held(computer, "claude", false)
  await computer.release("claude")
  await expect(window.locator(".status [role=status]")).toHaveText("No agent running")
  // Nothing starts an agent any more once Workbench is gone.
  await leave(app)
  expect((await computer.calls("claude")).filter(call => call.includes("--mcp-config"))).toEqual([])
  expect(await computer.settings()).toMatchObject({ setup: "deferred" })
})

test("#10 switching agents can be cancelled while the other one is checked", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
  const { app, window } = await start()
  await window.getByRole("button", { name: "Continue" }).click()
  const status = window.locator(".status [role=status]")
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  const pid = await computer.session("claude")
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, holds: true })
  await window.getByRole("button", { name: "Choose agent" }).click()
  await window.getByRole("button", { name: "Codex", exact: true }).click()
  await expect(status).toContainText("Starting Codex…")
  await held(computer, "codex", true)
  await window.screenshot({ path: shot("switch-pending") })
  await window.locator(".status").getByRole("button", { name: "Cancel" }).click()
  await expect(status).toHaveText("Claude Code ready")
  await expect(window.getByRole("region", { name: "Console" }).getByRole("alert")).toBeHidden()
  await held(computer, "codex", false)
  await computer.release("codex")
  await expect(status).toHaveText("Claude Code ready")
  expect(alive(pid)).toBe(true)
  await leave(app)
  expect((await computer.calls("codex")).filter(call => call.includes("--no-daemon"))).toEqual([])
})

test("#10 closing Workbench while Claude Code replaces its own program leaves the command in place", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, updates: "held" })
  const { app, window } = await start()
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  await expect.poll(() => computer.has("claude"), { intervals: [50] }).toBe(false)
  const session = await computer.session("claude")
  await leave(app)
  // The agent is gone at once, and its update isn't cut off with it.
  await expect.poll(() => alive(session)).toBe(false)
  expect(computer.has("claude")).toBe(false)
  await computer.release("claude")
  await expect.poll(() => computer.has("claude")).toBe(true)

  const again = await start()
  await again.window.getByRole("button", { name: "Start session" }).click()
  await expect(screen(again.window, "Claude Code terminal")).toContainText("Claude Code 2.2.0")
})

test("#10 choosing another agent doesn't hide the start that is running", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
  const { window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(window.getByRole("button", { name: "Continue" })).toBeEnabled()
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  await window.keyboard.type("exit\r")
  await expect(window.getByRole("heading", { name: "Session ended" })).toBeVisible()
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, holds: true })
  await window.getByRole("button", { name: "Start session" }).click()
  await held(computer, "claude", true)
  await window.getByRole("button", { name: "Choose agent" }).click()
  await window.getByRole("button", { name: "Codex", exact: true }).click()
  await expect(window.getByRole("region", { name: "Console" }).getByRole("alert")).toHaveText("Another agent is still starting.")
  const status = window.locator(".status")
  await expect(status).toContainText("Starting Claude Code…")
  await expect(status.getByRole("button", { name: "Cancel" })).toBeVisible()
  await expect(window.getByRole("button", { name: "Start session" })).toBeDisabled()
  await window.screenshot({ path: shot("start-other-refused") })
  await computer.release("claude")
  await expect(status).toContainText("Claude Code ready")
  await expect(window.getByRole("region", { name: "Console" }).getByRole("alert")).toBeHidden()
})

test("#10 cancelling a start takes the refusal of another agent along", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
  const { window } = await start()
  // Only an agent that the member chose can be started from Workspace.
  await window.getByRole("radio", { name: "Codex" }).click()
  await window.getByRole("radio", { name: "Claude Code" }).click()
  await expect(window.getByRole("button", { name: "Continue" })).toBeEnabled()
  // Windows keeps a command file busy while a check still runs it.
  for (const tool of ["last30days", "treg"]) await expect(row(window, tool)).not.toContainText("Checking…")
  await window.getByRole("button", { name: "Set up later" }).click()
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, holds: true })
  await window.getByRole("button", { name: "Start session" }).click()
  await held(computer, "claude", true)
  await window.getByRole("button", { name: "Choose agent" }).click()
  await window.getByRole("button", { name: "Codex", exact: true }).click()
  await expect(window.getByRole("region", { name: "Console" }).getByRole("alert")).toHaveText("Another agent is still starting.")
  await window.locator(".status").getByRole("button", { name: "Cancel" }).click()
  await expect(window.locator(".status [role=status]")).toHaveText("No agent running")
  await expect(window.getByRole("region", { name: "Console" }).getByRole("alert")).toBeHidden()
  await window.screenshot({ path: shot("start-cancelled-after-refusal") })
})

test("#10 text without a key press, as the emoji panel sends it, reaches the agent once", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { window } = await start()
  await window.getByRole("button", { name: "Continue" }).click()
  const terminal = screen(window, "Claude Code terminal")
  await expect(terminal).toContainText("> ")
  await window.keyboard.type("a")
  // The shortcut that opens the panel may never report its release.
  await window.keyboard.down("Shift")
  await window.keyboard.insertText("🎉 ț")
  await window.keyboard.up("Shift")
  await window.keyboard.type("b")
  await window.keyboard.insertText("dictated words")
  // xterm itself passes on what an input method composed.
  const typing = await window.context().newCDPSession(window)
  await typing.send("Input.imeSetComposition", { text: "か", selectionStart: 1, selectionEnd: 1 })
  await typing.send("Input.insertText", { text: "課" })
  await window.waitForTimeout(200)
  await window.keyboard.press("Enter")
  await expect(terminal).toContainText(/you said a🎉\s+țbdictated words課\s*>/)
})

test("#10 the agent menu stays beside an open website at every width", async ({ computer, products, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start()
  await window.getByRole("button", { name: "Continue" }).click()
  products.mentat.member = "member"
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  const site = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.contentView.children[0]?.getBounds().x ?? 0)
  for (const [width, height] of [[1440, 900], [940, 700], [745, 700], [390, 844]] as const) {
    await resize(app, window, width, height)
    const left = window.locator(".left")
    await expect.poll(async () => Math.abs(await site() - ((await left.boundingBox())?.width ?? 0))).toBeLessThan(1)
    // The longest name leaves the last button of the console whole, and is itself not cut off.
    const agentName = window.getByRole("button", { name: "Choose agent" })
    await expect(agentName).toHaveText("Claude Code")
    const [consoleBox, options, name] = await Promise.all([left, window.getByRole("button", { name: "Console options" }), agentName].map(part => part.boundingBox()))
    expect((options?.x ?? 0) + (options?.width ?? 0)).toBeLessThan(consoleBox?.width ?? 0)
    expect(options?.x ?? 0).toBeGreaterThanOrEqual((name?.x ?? 0) + (name?.width ?? 0))
    expect(await agentName.evaluate(button => button.scrollWidth <= button.clientWidth)).toBe(true)
    await agentName.click()
    const menu = await window.locator(".popup").boundingBox()
    if (!menu) throw new Error("The menu isn't open")
    expect(menu.x).toBeGreaterThanOrEqual(0)
    expect(menu.x + menu.width).toBeLessThanOrEqual(await site())
    expect(await window.locator(".popup").evaluate(popup => popup.scrollWidth <= popup.clientWidth)).toBe(true)
    await window.screenshot({ path: shot(`agent-menu-${width}`), animations: "disabled" })
    await window.keyboard.press("Escape")
  }
})

test("#10 nothing starts by itself after a restart, and one click does", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
  const first = await start()
  await first.window.getByRole("radio", { name: "Codex" }).click()
  await first.window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(first.window, "Codex terminal")).toContainText("Codex 0.179.0")
  await leave(first.app)
  const calls = (await computer.calls("codex")).length

  const { window } = await start()
  await expect(window.getByRole("heading", { name: "Codex isn’t running" })).toBeVisible()
  expect(await computer.calls("codex")).toHaveLength(calls)
  await window.screenshot({ path: shot("session-not-running") })
  await window.getByRole("button", { name: "Start session" }).click()
  await expect(screen(window, "Codex terminal")).toContainText("Codex 0.179.0")
})

test("#10 the terminal follows the window, and keeps up with long output", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start()
  await window.getByRole("button", { name: "Continue" }).click()
  const terminal = screen(window, "Claude Code terminal")
  await expect(terminal).toContainText("> ")

  await window.keyboard.type("flood 20000\r")
  await expect(terminal).toContainText("line 19999", { timeout: 120_000 })
  let columns = 0
  for (const [width, height] of [[1440, 900], [390, 844], [1280, 720]] as const) {
    await resize(app, window, width, height)
    // The program has the size that the pane shows.
    const before = columns
    await expect.poll(async () => { columns = await columnsOf(window, terminal); return columns }).not.toBe(before)
    await expectToFit(window)
    // No letter is cut off at the end of a full line.
    expect(await terminal.evaluate(rows => [...rows.querySelectorAll("span")].every(text =>
      text.getBoundingClientRect().right <= rows.getBoundingClientRect().right + 1))).toBe(true)
    await window.screenshot({ path: shot(`session-${width}`) })
  }
})

test("#10 the terminal copies and pastes", async ({ computer, start }) => {
  test.skip(process.platform !== "linux", "Anywhere else the clipboard belongs to whoever runs this test")
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const { app, window } = await start()
  await window.getByRole("button", { name: "Continue" }).click()
  const terminal = screen(window, "Claude Code terminal")
  await expect(terminal).toContainText("> ")

  await window.keyboard.type("pasted-word\r")
  await expect(terminal).toContainText("you said pasted-word")
  const { x, y } = await pointAt(window, terminal.getByText("you said pasted-word"))
  await window.mouse.dblclick(x, y)
  await window.keyboard.press("Control+Shift+C")
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe("you")
  await window.keyboard.press("Control+Shift+V")
  await window.keyboard.type("-again\r")
  await expect(terminal).toContainText("you said you-again")
})

test("leaving before the page is there ends quietly", async ({ start }) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await leave((await start()).app)
  }
})

test("opening Workbench again while it still stops brings it back once", async ({ computer, start }) => {
  // Codex never confirms the cancelled sign-in, so stopping takes a moment.
  await computer.install("codex", { version: CODEX_VERSION, ignores: ["account/login/cancel"] })
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  await row(window, "codex").getByRole("button", { name: "Sign in" }).click()
  await expect.poll(opened).toHaveLength(1)

  // A copy that Electron starts itself is out of the test's reach, so only the request for it is recorded.
  const log = join(computer.home, "lifetime.log")
  // However long the other copies take to start, this one isn't gone before both have asked for it.
  const program = await app.evaluate(({ app, dialog }, file) => {
    const { appendFileSync } = process.getBuiltinModule("node:fs")
    app.relaunch = () => appendFileSync(file, "relaunch\n")
    dialog.showErrorBox = (title, text) => appendFileSync(file, `${title} ${text}\n`)
    const leave = app.quit.bind(app)
    let asked = 0
    let stopped = false
    const quitOnce = () => { if (stopped && asked === 2) leave() }
    app.on("second-instance", () => {
      asked += 1
      quitOnce()
    })
    app.quit = () => {
      app.quit = () => {
        stopped = true
        quitOnce()
      }
      leave()
    }
    return process.execPath
  }, log)
  const left = app.waitForEvent("close")
  await closeWindow(app)
  const copies = [1, 2].map(() => spawn(program, [DESKTOP, `--user-data-dir=${computer.data}`], { env: { ...computer.env }, stdio: "ignore" }))
  try {
    expect(await Promise.all(copies.map(copy => once(copy, "exit")))).toEqual([[0, null], [0, null]])
  } finally {
    for (const copy of copies) copy.kill("SIGKILL")
  }
  await left
  expect(await readFile(log, "utf8")).toBe("relaunch\n")
})

test("#11 choosing a product opens its own site beside the console", async ({ products, start }) => {
  const { app, window } = await start()
  products.mentat.member = "member"
  products.mentat.page = "<h1>Product page</h1><a href='https://elsewhere.test/'>Elsewhere</a>"
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toHaveAttribute("aria-pressed", "true")

  const view = async () => (await views(app))[0]
  await expect.poll(view).toMatchObject({ visible: true, url: "https://mentat.business/dashboard" })
  const site = siteOf(app, products.mentat)
  expect(await site?.evaluate("[typeof window.workbench, typeof require, typeof process]")).toEqual(["undefined", "undefined", "undefined"])
  expect((await view())?.bounds).toEqual(await slotOf(window))

  // Another tab takes its place, and it stays open behind that.
  await window.getByRole("button", { name: "Fuseki", exact: true }).click()
  await expect.poll(async () => (await view())?.visible).toBe(false)
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect.poll(async () => (await view())?.visible).toBe(true)

  // The site can't leave the product.
  await site?.getByRole("link", { name: "Elsewhere" }).click({ noWaitAfter: true })
  await expect(window.getByText("elsewhere.test isn’t part of Mentat, so it can’t open here.")).toBeVisible()
  await expect.poll(view).toMatchObject({ visible: true, url: "https://mentat.business/dashboard" })

  // Settings covers the site, and coming back shows it again.
  await window.getByRole("button", { name: "Settings" }).click()
  await expect.poll(async () => (await view())?.visible).toBe(false)
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await expect.poll(async () => (await view())?.visible).toBe(true)
})

test("a refused link says what can't open, and mentions sign-in only while signing in", async ({ products, start }) => {
  const { app, window } = await start()
  products.mentat.member = "member"
  products.mentat.page = `<h1>Product page</h1>
    <a id="mail" href="mailto:member@example.test">Mail</a>
    <a id="blank" href="about:blank" target="_blank">Blank</a>
    <a id="docs" href="https://docs.example.test/help" target="_blank">Docs</a>
    <a id="realm" href="https://keycloak.quantarcane.io/realms/mentat/auth">Sign in</a>`
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  const notice = window.locator(".notice")
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Product page")
  const site = siteOf(app, products.mentat)
  const choose = (id: string) => site?.evaluate(target => document.getElementById(target)?.click(), id)

  await choose("docs")
  await expect(notice).toHaveText("docs.example.test isn’t part of Mentat, so it can’t open here.")
  await choose("mail")
  await expect(notice).toHaveText("That link can’t open here.")
  await choose("docs")
  await expect(notice).toContainText("docs.example.test")
  await choose("blank")
  await expect(notice).toHaveText("That link can’t open here.")
  await expect(window.getByRole("button", { name: "Continue in browser" })).toBeHidden()

  await choose("realm")
  await expect.poll(() => site?.getByRole("heading").textContent()).toBe("Sign in")
  await expect(notice).toBeHidden()
  await choose("other")
  await expect(notice).toContainText("accounts.example.test can’t open here. Sign in with your email and password")
})
