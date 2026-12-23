import { execFile } from "node:child_process"
import { createHash, createPublicKey } from "node:crypto"
import { existsSync } from "node:fs"
import { appendFile, chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir, hostname, tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test"
import { verifyRelease } from "@workbench/packaging/release"

import { leave, openSettings, openTab, recordBrowser, row, screen } from "../e2e/workbench.ts"
import { hasCodex, sameHomeForEveryTry, whyNoCodex } from "./publishers.linux.ts"

const PROGRAM = "/opt/Workbench Test/workbench-test"
const PACKAGE = "artifacts/packages/workbench-test-linux-x64.deb"
const shot = (name: string) => `artifacts/screens/linux-${name}.png`

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

let app: ElectronApplication
let window: Page

// eslint-disable-next-line no-empty-pattern -- Playwright reads the fixtures of a hook from this pattern.
test.beforeEach(({}, info) => sameHomeForEveryTry(info))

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

/** What the member's own terminal answers. */
async function inTerminal(command: string): Promise<string> {
  return (await promisify(execFile)("/bin/bash", ["-ilc", command])).stdout
}

/** Every installed file comes from the package whose checksum GitHub lists for this release. */
async function expectReviewedCodex(releases: string): Promise<void> {
  const [release = "", ...others] = await readdir(releases)
  expect(others).toEqual([])
  const [, version = "", target = ""] = /^([\d.]+)-(.+)$/.exec(release) ?? []
  const list = await (await fetch(`https://api.github.com/repos/openai/codex/releases/tags/rust-v${version}`)).json() as { assets: { name: string, digest: string, browser_download_url: string }[] }
  const listed = list.assets.find(({ name }) => name === `codex-package-${target}.tar.gz`)
  if (!listed) throw new Error("GitHub doesn't list the package")
  const bytes = Buffer.from(await (await fetch(listed.browser_download_url)).arrayBuffer())
  expect(`sha256:${createHash("sha256").update(bytes).digest("hex")}`).toBe(listed.digest)
  const folder = await mkdtemp(join(tmpdir(), "codex-package-"))
  await writeFile(join(folder, "package.tar.gz"), bytes)
  await mkdir(join(folder, "files"))
  await promisify(execFile)("tar", ["-xzf", join(folder, "package.tar.gz"), "-C", join(folder, "files")])
  const { stdout } = await promisify(execFile)("diff", ["-r", "--no-dereference", join(folder, "files"), join(releases, release)]).catch((error: unknown) => error as { stdout: string })
  // The installer adds one link of its own.
  expect(stdout.trim()).toBe(`Only in ${join(releases, release)}: codex`)
  await rm(folder, { recursive: true })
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
  await expect(row(window, "codex")).toContainText("Needs Ubuntu 20.04, Debian 10 or later · tar")
  await expect(row(window, "last30days")).toContainText(/Missing.*Install/)
  await expect(row(window, "treg")).toContainText(/Disconnected.*Connect/)
  await expect(row(window, "background-routines")).toContainText(/0\.1\.0.*Installed.*Enable/)
  expect(existsSync(join(homedir(), ".config", "autostart"))).toBe(false)
  await window.screenshot({ path: shot("first-launch") })

  await leave(app)
  for (const pid of (await readFile(background, "utf8")).trim().split("\n")) process.kill(Number(pid))
  await rm(background)
  await writeFile(profile, original)
})

test("#3 to #7 Claude Code installs from its publisher @publishers", async () => {
  const home = homedir()
  const versions = join(home, ".local", "share", "claude", "versions")
  const downloads = join(home, ".config", "Workbench Test", "downloads")
  await open()
  const claude = row(window, "claude-code")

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
  await expect(row(window, "codex")).toContainText("Missing")
  await app.close()

  // The member's own terminal finds it, and a new start finds it again.
  expect(await inTerminal("claude --version")).toContain("(Claude Code)")
  await open()
  await expect(row(window, "claude-code")).toContainText(/Installed.*Sign in/, { timeout: 30_000 })
  await window.getByRole("button", { name: "Set up later" }).click()
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toBeVisible()
  await window.screenshot({ path: shot("deferred") })
  await app.close()
})

test("#3 to #7 Codex installs from its publisher beside Claude Code @publishers", async () => {
  const reason = await whyNoCodex(test.info())
  test.skip(reason !== undefined, reason)

  const home = homedir()
  await mkdir(join(home, ".codex"), { recursive: true })
  await writeFile(join(home, ".codex", "config.toml"), "model_reasoning_effort = \"low\"\n")
  await open()
  await openSettings(window)
  const claude = row(window, "claude-code")
  const codex = row(window, "codex")
  const codexPlan = await review("codex", "Codex")
  await expect(codexPlan).toContainText("OpenAI OpCo, LLC")
  await window.screenshot({ path: shot("codex-review") })
  await codexPlan.getByRole("button", { name: "Install" }).click()
  await expect(codex).toContainText(/\d+\.\d+\.\d+.*Installed.*Sign in/, { timeout: 600_000 })
  await expect(claude).toContainText("Installed")
  await window.screenshot({ path: shot("both-installed") })
  expect(await readdir(join(home, ".config", "Workbench Test", "downloads"))).toEqual([])
  await expectReviewedCodex(join(home, ".codex", "packages", "standalone", "releases"))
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

  expect(await inTerminal("claude --version; codex --version")).toMatch(/\(Claude Code\)[\s\S]*codex-cli/)
  await open()
  await openSettings(window)
  for (const tool of ["claude-code", "codex"]) await expect(row(window, tool)).toContainText(/Installed.*Sign in/, { timeout: 30_000 })
  await app.close()
  await rm(join(home, ".cache"), { recursive: true, force: true })
})

/**
 * No test account exists, so a completed sign-in can't be shown here. The agents count a token or key they haven't
 * tried as signed in, which is enough to open a real session. Nothing is sent: the address answers nobody.
 */
const UNTRIED = "export ANTHROPIC_BASE_URL=http://127.0.0.1:9 ANTHROPIC_AUTH_TOKEN=untried DISABLE_AUTOUPDATER=1\n"

function programs(name: string): Promise<number[]> {
  return promisify(execFile)("/bin/sh", ["-c", "for p in /proc/[0-9]*; do [ \"$(readlink $p/exe)\" ] && echo \"${p#/proc/} $(tr '\\0' ' ' < $p/cmdline)\"; done; true"])
    .then(({ stdout }) => stdout.split("\n").filter(line => line.includes(`.local/bin/${name}`)).map(line => Number.parseInt(line, 10)))
}

test("#6, #8 and #10 the real agents sign in, refuse to start while signed out, and open a session @sessions", async () => {
  const home = homedir()
  const withCodex = await hasCodex(test.info())
  await open()
  const claude = row(window, "claude-code")
  const proceed = window.getByRole("button", { name: "Continue" })
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(claude).toContainText(/Installed.*Sign in/, { timeout: 30_000 })
  await expect(proceed).toBeDisabled()
  const refused = await window.evaluate(() => self.workbench.openTab({ agent: "claude-code" }))
  expect(refused).toMatchObject({ ok: false, error: { reason: "Claude Code is signed out." } })
  if (withCodex) {
    expect(await window.evaluate(() => self.workbench.openTab({ agent: "codex" })))
      .toMatchObject({ ok: false, error: { reason: "Codex is signed out." } })
  }

  // Claude Code's own sign-in, started and cancelled.
  await claude.getByRole("button", { name: "Sign in" }).click()
  await window.getByRole("button", { name: "Claude subscription" }).click()
  await expect(screen(window, "Sign in to Claude Code")).toContainText(/claude\.ai\/oauth[\s\S]*Paste code here/, { timeout: 30_000 })
  expect(await programs("claude")).not.toEqual([])
  await claude.getByRole("button", { name: "Cancel" }).click()
  await expect(claude).toContainText(/Cancelled.*Sign in/, { timeout: 30_000 })
  await expect.poll(() => programs("claude")).toEqual([])
  expect(existsSync(join(home, ".claude", ".credentials.json"))).toBe(false)
  await window.screenshot({ path: shot("claude-sign-in-cancelled") })
  await app.close()

  const profile = join(home, ".bashrc")
  await writeFile(profile, UNTRIED + await readFile(profile, "utf8"))
  if (withCodex) await inTerminal("printf untried-key | codex login --with-api-key")
  await open()
  await window.getByRole("button", { name: "Settings" }).click()
  for (const tool of ["claude-code", ...withCodex ? ["codex"] : []]) await expect(row(window, tool)).toContainText("Ready", { timeout: 30_000 })
  await window.getByRole("radio", { name: "Claude Code" }).click()
  await window.getByRole("button", { name: "Continue" }).click()
  const session = screen(window, "Claude Code terminal")
  // A new profile starts with Claude Code's own questions.
  await expect(session).toContainText("Choose the text style", { timeout: 60_000 })
  await window.keyboard.press("Enter")
  await expect(session).toContainText("Press Enter to continue")
  await window.keyboard.press("Enter")
  await expect(session).toContainText("Yes, I trust this folder", { timeout: 30_000 })
  // Claude Code ignores keys that arrive together with this question.
  await window.waitForTimeout(1000)
  await window.keyboard.press("ArrowDown")
  await expect(session).toContainText(/❯\s*Yes, I trust/)
  await window.waitForTimeout(1000)
  await window.keyboard.press("Enter")
  await expect(session).toContainText(/Claude Code v\d/, { timeout: 30_000 })
  await window.keyboard.type("typed in Workbench")
  await expect(session).toContainText("typed in Workbench")
  await window.screenshot({ path: shot("claude-session") })
  const pids = await programs("claude")
  expect(pids).not.toEqual([])

  if (withCodex) {
    await openTab(window, "Codex")
    await expect(screen(window, "Codex terminal")).toContainText("OpenAI Codex", { timeout: 60_000 })
    // Both run beside each other, each in its own tab.
    expect(await programs("claude")).not.toEqual([])
    await window.screenshot({ path: shot("codex-session") })
    expect(await programs("codex")).not.toEqual([])
  }
  await leave(app)
  for (const name of ["claude", "codex"]) await expect.poll(() => programs(name)).toEqual([])
  await rm(join(home, ".codex", "auth.json"), { force: true })
})
