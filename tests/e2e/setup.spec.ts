import { existsSync } from "node:fs"
import { mkdir, readdir, writeFile } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"

import { CLAUDE_MANIFEST, CLAUDE_VERSION, claudeBinary, CODEX_VERSION, recordedPublishers, replace } from "../fixtures/publishers.ts"
import { expect, leave, pressTwice, recordBrowser, row, servePublishers, test } from "./workbench.ts"

const shot = (name: string) => `artifacts/screens/${name}.png`

test("#1 the first start shows this computer, the agent picker and one next step per tool", async ({ computer, start }) => {
  const { app, window } = await start()
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  await expect(window.locator(".computer")).toContainText(hostname())
  await expect(window.getByRole("radio", { name: "Claude Code" })).toBeChecked()
  await expect(row(window, "claude-code")).toContainText("Missing")
  await expect(row(window, "claude-code").getByRole("button", { name: "Install" })).toBeVisible()
  await expect(row(window, "codex").getByRole("button", { name: "Install" })).toBeVisible()
  await expect(row(window, "last30days")).toContainText(/Missing.*Install/)
  await expect(row(window, "treg")).toContainText(/Disconnected.*Connect/)
  await expect(row(window, "background-routines")).toContainText(/Installed.*Enable/)
  await expect(row(window, "claude-code")).toContainText(/Needs .+ · 4 GB of memory/)
  await expect(row(window, "codex")).toContainText(/Needs \S+/)
  await expect(row(window, "last30days")).toContainText("Needs Python 3.12 or later")
  await expect(row(window, "treg")).toContainText("Needs a Treg account")
  // Nothing was registered to start at login and no setup choice was made for the member.
  expect(await app.evaluate(({ app }) => app.getLoginItemSettings().openAtLogin)).toBe(false)
  expect(await computer.settings()).toMatchObject({ setup: "new", enabled: false })
  await window.screenshot({ path: shot("setup-first") })
})

test("#2 Settings shows what changed outside Workbench", async ({ computer, start }) => {
  await writeFile(join(computer.data, "settings.json"), JSON.stringify({
    schema: 1, deviceId: crypto.randomUUID(), setup: "deferred", large: false, enabled: false,
    selected: { agent: "claude-code", profileId: "default" },
  }))
  await computer.install("claude", { version: CLAUDE_VERSION })
  const { window } = await start()
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(window.getByRole("heading", { name: "Agents and tools" })).toBeVisible()
  await expect(row(window, "claude-code")).toContainText(/2\.1\.352.*Installed.*Sign in/)
  await expect(row(window, "codex")).toContainText(/Missing.*Install/)
  await expect(row(window, "last30days")).toContainText(/Missing.*Install/)
  await expect(row(window, "treg")).toContainText(/Disconnected.*Connect/)
  await expect(row(window, "background-routines")).toContainText(/Installed.*Enable/)
  await window.screenshot({ path: shot("settings-agents") })

  // The member changes the computer from a terminal and comes back to the page.
  await computer.install("codex", { version: CODEX_VERSION })
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(row(window, "codex")).toContainText(/0\.179\.0.*Installed.*Sign in/)
})

for (const { tool, name, publisher, source } of [
  { tool: "claude-code", name: "Claude Code", publisher: "Anthropic, PBC", source: "https://downloads.claude.ai/" },
  { tool: "codex", name: "Codex", publisher: "OpenAI OpCo, LLC", source: "https://releases.openai.com/" },
]) {
  test(`#3 Install shows the plan for ${name} before anything changes`, async ({ computer, start }) => {
    const { app, window } = await start()
    await servePublishers(app, await recordedPublishers())
    await row(window, tool).getByRole("button", { name: "Install" }).click()
    const review = window.getByRole("region", { name: `Install ${name}` })
    await expect(review).toBeFocused()
    for (const text of [publisher, source, process.arch, "Operating system", "Prerequisites", "Changes to this computer", "MB download"]) {
      await expect(review).toContainText(text)
    }
    await window.screenshot({ path: shot(`review-${tool}`) })
    await review.getByRole("button", { name: "Cancel" }).click()
    await expect(review).toBeHidden()
    await expect(row(window, tool).getByRole("button", { name: "Install" })).toBeFocused()
    expect(computer.installedByPublishers()).toEqual([])
  })
}

test("#3 choosing the other agent keeps the open review", async ({ start }) => {
  const { app, window } = await start()
  await servePublishers(app, await recordedPublishers())
  await row(window, "codex").getByRole("button", { name: "Install" }).click()
  const review = window.getByRole("region", { name: "Install Codex" })
  await expect(review).toBeVisible()
  await window.getByRole("radio", { name: "Codex" }).click()
  // The tools kept in the other agent's profile are read, and the review is still there afterwards.
  await expect(window.getByRole("heading", { name: "Optional tools for Codex" })).toBeVisible()
  await expect(row(window, "treg")).toContainText(/Disconnected.*Connect/)
  await expect(row(window, "background-routines")).toContainText(/Installed.*Enable/)
  await expect(review).toBeVisible()
  await review.getByRole("button", { name: "Cancel" }).click()
  await expect(review).toBeHidden()
})

test("#5 and #6 one download runs, survives leaving the page and stops on Cancel", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION })
  const { app, window } = await start()
  const routes = { ...await recordedPublishers(), [claudeBinary()]: Buffer.alloc(512 * 1024) }
  await servePublishers(app, routes, claudeBinary())
  const claude = row(window, "claude-code")
  await claude.getByRole("button", { name: "Install" }).click()
  await window.getByRole("region", { name: "Install Claude Code" }).getByRole("button", { name: "Install" }).click()
  await expect(claude).toContainText(/Installing… [1-9]\d*%/, { timeout: 20_000 })
  await expect(window.getByRole("progressbar")).toHaveCount(1)

  // A second request for the same step joins the first one.
  await window.evaluate(() => void self.workbench.setup({
    profile: { agent: "claude-code", profileId: "default" }, tool: "claude-code", action: "install",
    operationId: crypto.randomUUID(), planId: crypto.randomUUID(),
  }))
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(claude).toContainText("Installing…")
  await expect(window.getByRole("progressbar")).toHaveCount(1)
  expect(await readdir(join(computer.data, "downloads"))).toHaveLength(1)
  await window.screenshot({ path: shot("installing") })

  await claude.getByRole("button", { name: "Cancel" }).click()
  await expect(claude).toContainText("Cancelled")
  await expect(claude.getByRole("button", { name: "Install" })).toBeVisible()
  await expect(row(window, "codex")).toContainText(/Installed.*Sign in/)
  expect(await readdir(join(computer.data, "downloads"))).toEqual([])
  expect(computer.installedByPublishers()).toEqual([])
  await window.screenshot({ path: shot("cancelled") })
})

test("#5 pressing a step twice starts it once, and pressing Cancel twice doesn't start it again", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION })
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  const codex = row(window, "codex")
  await pressTwice(window, codex.getByRole("button", { name: "Sign in" }))
  await expect.poll(opened).toHaveLength(1)
  await expect(codex).toContainText("Signing in…")
  await window.screenshot({ path: shot("signing-in") })
  await pressTwice(window, codex.getByRole("button", { name: "Cancel" }))
  await expect(codex).toContainText(/Cancelled.*Sign in/)

  // The keyboard stays on the step, so a second Enter reaches nothing else.
  await codex.getByRole("button", { name: "Sign in" }).focus()
  await window.keyboard.press("Enter")
  await expect(codex).toContainText("Signing in…")
  await window.keyboard.press("Enter")
  await expect.poll(opened).toHaveLength(2)
  await expect(codex).toContainText("Signing in…")
  expect((await computer.calls("codex")).filter(call => call.endsWith("account/login/start"))).toHaveLength(2)
})

test("#6 cancelling a sign-in keeps the agent and offers Sign in again", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION })
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  const codex = row(window, "codex")
  await codex.getByRole("button", { name: "Sign in" }).click()
  await expect(codex).toContainText("Signing in…")
  await expect.poll(opened).toEqual([expect.stringContaining("https://auth.openai.com/")])
  await codex.getByRole("button", { name: "Cancel" }).click()
  await expect(codex).toContainText(/0\.179\.0.*Cancelled.*Sign in/)
  expect(await computer.calls("codex")).toContain("codex app-server account/login/cancel")
})

test("#6 a sign-in that Codex never answers can be cancelled, and leaving ends it", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION, ignores: ["account/login/start"] })
  const { app, window } = await start()
  const codex = row(window, "codex")
  const waiting = async (count: number) => {
    await codex.getByRole("button", { name: "Sign in" }).click()
    await expect.poll(async () => (await computer.calls("codex")).filter(call => call.endsWith("account/login/start"))).toHaveLength(count)
  }
  await waiting(1)
  await codex.getByRole("button", { name: "Cancel" }).click()
  await expect(codex).toContainText(/0\.179\.0.*Cancelled.*Sign in/)

  await waiting(2)
  await leave(app)
})

test("#7 a changed release list is refused and Retry works once it is right again", async ({ computer, start }) => {
  const { app, window } = await start()
  const routes = await recordedPublishers()
  const manifest = routes[CLAUDE_MANIFEST] ?? Buffer.of()
  await servePublishers(app, { ...routes, [CLAUDE_MANIFEST]: replace(manifest, "\"size\": ", "\"size\": 1") })
  const claude = row(window, "claude-code")
  await claude.getByRole("button", { name: "Install" }).click()
  await expect(claude).toContainText("Verification failed. The release list isn't signed by Anthropic.")
  await window.screenshot({ path: shot("verification-failed") })

  await servePublishers(app, routes)
  await claude.getByRole("button", { name: "Retry" }).click()
  await window.getByRole("region", { name: "Install Claude Code" }).getByRole("button", { name: "Install" }).click()
  // The address of the program itself isn't served, so the download fails like a lost connection.
  await expect(claude).toContainText("Connection failed.")
  await expect(claude.getByRole("button", { name: "Retry" })).toBeVisible()
  expect(computer.installedByPublishers()).toEqual([])
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.getByRole("button", { name: "Sign in to Mentat" })).toBeVisible()
})

test("#7 a changed program never runs", async ({ computer, start }) => {
  const { app, window } = await start()
  await servePublishers(app, { ...await recordedPublishers(), [claudeBinary()]: Buffer.from("changed") })
  const claude = row(window, "claude-code")
  await claude.getByRole("button", { name: "Install" }).click()
  await window.getByRole("region", { name: "Install Claude Code" }).getByRole("button", { name: "Install" }).click()
  await expect(claude).toContainText("Verification failed. The download doesn't match the publisher's checksum.")
  expect(await readdir(join(computer.data, "downloads"))).toEqual([])
  expect(computer.installedByPublishers()).toEqual([])
})

test("#7 an unsupported platform leads to the publisher's instructions", async ({ start }) => {
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  const routes = await recordedPublishers()
  for (const url of Object.keys(routes).filter(url => url.includes("codex"))) {
    routes[url] = replace(routes[url] ?? Buffer.of(), "codex-package-", "codex-other-")
  }
  await servePublishers(app, routes)
  await row(window, "codex").getByRole("button", { name: "Install" }).click()
  await expect(row(window, "codex")).toContainText("Unsupported platform.")
  await row(window, "codex").getByRole("button", { name: "Publisher setup instructions" }).click()
  await expect.poll(opened).toEqual(["https://learn.chatgpt.com/docs/codex/cli"])
})

test("#7 a command that never answers times out with Retry", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION, delayMs: 60_000 })
  const { window } = await start()
  await expect(row(window, "codex")).toContainText("Check timed out", { timeout: 25_000 })
  await computer.install("codex", { version: CODEX_VERSION })
  await row(window, "codex").getByRole("button", { name: "Retry" }).click()
  await expect(row(window, "codex")).toContainText(/Installed.*Sign in/)
})

test("#7 agents that don't answer everything still show what is known", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, background: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, ignores: ["initialize"] })
  const { app, window } = await start()
  await expect(row(window, "claude-code")).toContainText(/2\.1\.352.*Installed.*Sign in/, { timeout: 12_000 })
  await expect(row(window, "codex")).toContainText(/0\.179\.0.*Ready.*Test/, { timeout: 12_000 })

  // The background program still runs and holds its output, and Workbench leaves without it.
  await leave(app)
  await computer.stopBackground("claude")
})

test("#7 a shell that can't be read is named beside the agents, and Retry is offered", async ({ start }) => {
  test.skip(process.platform === "win32", "Windows gives every program the same variables")
  const { window } = await start({ SHELL: "/bin/false" })
  for (const tool of ["claude-code", "codex", "last30days", "treg"]) {
    await expect(row(window, tool)).toContainText("Workbench couldn't read the settings of your shell (/bin/false).")
    await expect(row(window, tool).getByRole("button", { name: "Retry" })).toBeVisible()
  }
})

test("#7 a download left by a crash is gone after the next start", async ({ computer, start }) => {
  const downloads = join(computer.data, "downloads")
  await mkdir(join(downloads, "install-crash"), { recursive: true })
  await writeFile(join(downloads, "install-crash", "claude"), "half a program")
  await start()
  await expect.poll(() => existsSync(downloads)).toBe(false)
})

test("setup works from the keyboard at every width", async ({ start }) => {
  const { app, window } = await start()
  await servePublishers(app, await recordedPublishers())
  await row(window, "codex").getByRole("button", { name: "Install" }).focus()
  await window.keyboard.press("Enter")
  const review = window.getByRole("region", { name: "Install Codex" })
  await expect(review).toBeFocused()
  await window.keyboard.press("Escape")
  await expect(review).toBeHidden()
  await mkdir("artifacts/screens", { recursive: true })
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(...size), [width, height] as [number, number])
    await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThanOrEqual(width + 2)
    expect(await window.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await window.screenshot({ path: shot(`setup-${width}`) })
  }
})

test("#11 a choice that can't be saved says so, and works once it can be", async ({ computer, start }) => {
  const { window } = await start()
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  const unlockSettings = await computer.lockSettings()

  const alert = window.getByRole("alert")
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(alert).toContainText("Your choice couldn't be saved.")
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  await window.screenshot({ path: shot("setup-not-saved") })
  await window.getByRole("radio", { name: "Codex" }).click()
  // The message moves to the choice that failed last.
  await expect(window.locator(".picker + [role=alert]")).toContainText("Your choice couldn't be saved.")
  await expect(alert).toHaveCount(1)
  await expect(window.getByRole("radio", { name: "Claude Code" })).toBeChecked()
  await window.screenshot({ path: shot("agent-not-saved") })
  expect((await readdir(computer.data)).filter(file => file.endsWith(".next"))).toEqual([])

  await unlockSettings()
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.getByRole("button", { name: "Sign in to Mentat" })).toBeVisible()
  expect(await computer.settings()).toMatchObject({ setup: "deferred" })
})
