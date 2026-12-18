import { execFile } from "node:child_process"
import { createPublicKey } from "node:crypto"
import { existsSync } from "node:fs"
import { appendFile, chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test"
import { verifyRelease } from "@workbench/packaging/release"

import { leave, recordBrowser, row } from "../e2e/workbench.ts"

const PROGRAM = "/opt/Workbench Test/workbench-test"
const PACKAGE = "artifacts/packages/workbench-test-0.1.0-linux-amd64.deb"
const shot = (name: string) => `artifacts/screens/linux-${name}.png`

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

let app: ElectronApplication
let window: Page

async function open(): Promise<void> {
  app = await _electron.launch({ executablePath: PROGRAM, args: [], chromiumSandbox: true })
  window = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900))
}

async function review(tool: string, name: string) {
  await row(window, tool).getByRole("button", { name: /Install|Retry/ }).click()
  const region = window.getByRole("region", { name: `Install ${name}` })
  await expect(region).toBeVisible({ timeout: 30_000 })
  return region
}

test("the package is the one the test channel signed @package", async () => {
  const manifest: unknown = JSON.parse(await readFile(`${PACKAGE}.release.json`, "utf8"))
  const trustRoot = createPublicKey(await readFile("artifacts/signing/test-release-key.pub.pem"))
  await expect(verifyRelease(manifest, PACKAGE, trustRoot)).resolves.toMatchObject({ os: "linux", version: "0.1.0" })
})

test("#1 a clean computer opens setup with both agents missing @clean", async () => {
  // Programs the member's shell profile leaves running must hold back neither the checks nor the way out.
  const profile = join(homedir(), ".bashrc")
  const original = await readFile(profile)
  const background = join(homedir(), "background")
  await appendFile(profile, `\nsleep 300 & echo $! >> ${background}\n`)
  await open()
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  await expect(window.locator(".computer")).toContainText(hostname())
  await expect(row(window, "claude-code")).toContainText(/Missing.*Install/)
  await expect(row(window, "codex")).toContainText(/Missing.*Install/)
  await expect(row(window, "claude-code")).toContainText("Needs Ubuntu 20.04, Debian 10 or later · 4 GB of memory")
  await expect(row(window, "codex")).toContainText("curl or wget, and tar")
  await expect(row(window, "last30days")).toContainText(/Missing.*Install/)
  await expect(row(window, "treg")).toContainText(/Disconnected.*Connect/)
  await expect(row(window, "background-routines")).toContainText(/0\.1\.0.*Installed.*Enable/)
  expect(existsSync(join(homedir(), ".config", "autostart"))).toBe(false)
  await window.screenshot({ path: shot("first-launch") })

  // Without curl or wget OpenAI's installer can't run, and the row says what to do.
  await (await review("codex", "Codex")).getByRole("button", { name: "Install" }).click()
  await expect(row(window, "codex")).toContainText("Install curl or wget first.")
  await expect(row(window, "codex").getByRole("button", { name: "Retry" })).toBeVisible()
  await window.screenshot({ path: shot("missing-prerequisite") })
  expect(existsSync(join(homedir(), ".codex", "packages"))).toBe(false)
  await leave(app)
  for (const pid of (await readFile(background, "utf8")).trim().split("\n")) process.kill(Number(pid))
  await rm(background)
  await writeFile(profile, original)
})

test("#3 to #7 both agents install from their publishers @publishers", async () => {
  const home = homedir()
  const versions = join(home, ".local", "share", "claude", "versions")
  const downloads = join(home, ".config", "Workbench Test", "downloads")
  await mkdir(join(home, ".codex"), { recursive: true })
  await writeFile(join(home, ".codex", "config.toml"), "model_reasoning_effort = \"low\"\n")
  await open()
  const claude = row(window, "claude-code")
  const codex = row(window, "codex")

  // A folder the member can't write to stops the installation before the download.
  await mkdir(join(home, ".local"), { recursive: true })
  await chmod(join(home, ".local"), 0o555)
  await (await review("claude-code", "Claude Code")).getByRole("button", { name: "Install" }).click()
  await expect(claude).toContainText("Permission denied.", { timeout: 30_000 })
  await window.screenshot({ path: shot("permission-denied") })
  await chmod(join(home, ".local"), 0o755)

  // Cancel a real download.
  await (await review("claude-code", "Claude Code")).getByRole("button", { name: "Install" }).click()
  await expect(claude).toContainText(/Installing… [1-9]\d*%/, { timeout: 60_000 })
  await claude.getByRole("button", { name: "Cancel" }).click()
  await expect(claude).toContainText("Cancelled")
  expect(await readdir(downloads)).toEqual([])
  expect(existsSync(versions)).toBe(false)

  // Install it, and ask twice while it runs.
  const plan = await review("claude-code", "Claude Code")
  await expect(plan).toContainText("Anthropic, PBC")
  await expect(plan).toContainText("linux-x64/claude")
  await window.screenshot({ path: shot("claude-review") })
  await plan.getByRole("button", { name: "Install" }).click()
  await expect(claude).toContainText("Installing…")
  await window.evaluate(() => void self.workbench.setup({
    profile: { agent: "claude-code", profileId: "default" }, tool: "claude-code", action: "install",
    operationId: crypto.randomUUID(), planId: crypto.randomUUID(),
  }))
  await expect(claude).toContainText(/Installing… [1-9]\d*%/, { timeout: 60_000 })
  await window.screenshot({ path: shot("claude-installing") })
  await expect(claude).toContainText(/\d+\.\d+\.\d+.*Installed.*Sign in/, { timeout: 300_000 })
  expect(await readdir(versions)).toHaveLength(1)
  expect(await readdir(downloads)).toEqual([])
  await expect(codex).toContainText("Missing")

  const codexPlan = await review("codex", "Codex")
  await expect(codexPlan).toContainText("OpenAI OpCo, LLC")
  await window.screenshot({ path: shot("codex-review") })
  await codexPlan.getByRole("button", { name: "Install" }).click()
  await expect(codex).toContainText(/\d+\.\d+\.\d+.*Installed.*Sign in/, { timeout: 600_000 })
  await expect(claude).toContainText("Installed")
  await window.screenshot({ path: shot("both-installed") })
  expect(await readFile(join(home, ".codex", "config.toml"), "utf8")).toContain("model_reasoning_effort = \"low\"")

  // Cancel a real sign-in. Nothing is stored, and Sign in is offered again.
  const opened = await recordBrowser(app)
  await codex.getByRole("button", { name: "Sign in" }).click()
  await expect.poll(async () => (await opened()).map(url => new URL(url).origin), { timeout: 30_000 }).toEqual(["https://auth.openai.com"])
  await window.screenshot({ path: shot("codex-signing-in") })
  await codex.getByRole("button", { name: "Cancel" }).click()
  await expect(codex).toContainText(/Cancelled.*Sign in/, { timeout: 30_000 })
  expect(existsSync(join(home, ".codex", "auth.json"))).toBe(false)
  await app.close()

  // The member's own terminal finds both, and a new start finds them again.
  const shell = await promisify(execFile)("/bin/bash", ["-ilc", "claude --version; codex --version"])
  expect(shell.stdout).toMatch(/\(Claude Code\)[\s\S]*codex-cli/)
  await open()
  for (const tool of ["claude-code", "codex"]) {
    await expect(row(window, tool)).toContainText(/Installed.*Sign in/, { timeout: 30_000 })
  }
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.getByRole("button", { name: "Sign in to Mentat" })).toBeVisible()
  await window.screenshot({ path: shot("deferred") })
  await app.close()
  await rm(join(home, ".cache"), { recursive: true, force: true })
})
