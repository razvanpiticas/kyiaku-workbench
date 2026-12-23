import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { chmod, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { _electron, type ElectronApplication, expect, type Page, test } from "@playwright/test"

import { recordBrowser, row, servePublishers } from "../e2e/workbench.ts"
import { recordedPublishers } from "../fixtures/publishers.ts"
import { hasCodex, sameHomeForEveryTry } from "./publishers.linux.ts"

const COMMIT = "38a6cfb52081aa77c3bf9264cc254bc959d3903a"
const SLOW = { timeout: 180_000 }
const CLAUDE = ["Claude Code", "claude-code"] as const
const CODEX = ["Codex", "codex"] as const
const home = homedir()
const profile = join(home, ".bashrc")
const python = join(home, ".local", "bin", "python3.13")
const browser = join(home, "browser")
const shot = (name: string) => `artifacts/screens/linux-${name}.png`
const run = promisify(execFile)

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

let app: ElectronApplication
let window: Page
let original: string
let withCodex: boolean
let agents: readonly (typeof CLAUDE | typeof CODEX)[]

async function open(): Promise<void> {
  app = await _electron.launch({ executablePath: "/opt/Workbench Test/workbench-test", args: [], chromiumSandbox: true })
  window = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900))
  await window.getByRole("button", { name: "Settings" }).click()
}

async function choose(name: string) {
  await window.getByRole("radio", { name }).click()
  await expect(window.getByRole("heading", { name: `Optional tools for ${name}` })).toBeVisible()
}

async function disconnect(tool: string) {
  await row(window, tool).getByRole("button", { name: /^More for / }).click()
  await window.getByRole("button", { name: "Disconnect", exact: true }).click()
  await window.getByRole("region", { name: /^Disconnect/ }).getByRole("button", { name: "Disconnect" }).click()
}

/** Opens a page of the stand-in for Treg. Its authorization page always agrees. */
async function visit(page: string) {
  const { stdout } = await run("node", ["-e", "fetch(process.argv[1]).then(({ status }) => console.log(String(status)))", page], { env: { ...process.env, NODE_EXTRA_CA_CERTS: "/srv/treg/ca.pem" } })
  expect(stdout.trim()).toBe("200")
}

/** Lets both agents reach the stand-in for Treg. Claude Code only records the pages it opens. */
async function trustTreg() {
  await writeFile(browser, `#!/bin/sh\necho "$1" >> ${browser}.opened\n`)
  await chmod(browser, 0o755)
  await writeFile(profile, `export NODE_EXTRA_CA_CERTS=/srv/treg/ca.pem SSL_CERT_FILE=/srv/treg/ca.pem BROWSER=${browser}\n${original}`)
}

const commitIn = async (folder: string) => (await run("git", ["rev-parse", "HEAD"], { cwd: folder })).stdout.trim()

// eslint-disable-next-line no-empty-pattern -- Playwright reads the fixtures of a hook from this pattern.
test.beforeEach(async ({}, info) => {
  await sameHomeForEveryTry(info)
  original = await readFile(profile, "utf8")
  withCodex = await hasCodex(info)
  agents = withCodex ? [CLAUDE, CODEX] : [CLAUDE]
})
test.afterEach(async () => {
  await app.close()
  await writeFile(profile, original)
})

test("#15, #17 and #18 both real agents take the pinned last30days, and give it back one at a time", async () => {
  await open()
  const research = row(window, "last30days")
  const install = async () => {
    await research.getByRole("button", { name: /Install|Retry/ }).click()
    await window.getByRole("region", { name: "Install last30days" }).getByRole("button", { name: "Install" }).click()
    await expect(research).toContainText("Installing…")
    await expect(research).not.toContainText("Installing…", SLOW)
  }
  await choose("Claude Code")
  await expect(research).toContainText("Missing", SLOW)
  await install()
  await expect(research).toContainText(/Missing prerequisites: Python 3\.12 or later \(this computer has Python 3\.11\.\d+\)\. Nothing was installed\./)
  expect(existsSync(join(home, ".claude", "plugins", "marketplaces", "last30days-skill"))).toBe(false)
  await window.screenshot({ path: shot("last30days-old-python") })

  await writeFile(python, "#!/bin/sh\nLD_LIBRARY_PATH=/opt/python/lib exec /opt/python/bin/python3.13 \"$@\"\n")
  await chmod(python, 0o755)
  for (const [name, agent] of agents) {
    await choose(name)
    await expect(research).toContainText(/Missing|Not finished/, SLOW)
    await install()
    await expect(research).toContainText(/5\.0\.1.*Ready.*Test/)
    await expect(research).toContainText("Compatible. Mentat checked its scanner with version 4.10.0.")
    await research.getByRole("button", { name: "Test" }).click()
    await expect(research).toContainText("Testing…")
    await expect(research).toContainText(/Ready.*Test/, SLOW)
    await window.screenshot({ path: shot(`last30days-${agent}`) })
  }
  expect(await commitIn(join(home, ".claude", "plugins", "marketplaces", "last30days-skill"))).toBe(COMMIT)
  if (withCodex) expect(await commitIn(join(home, ".codex", "plugins", "cache", "last30days-skill", "last30days", "5.0.1"))).toBe(COMMIT)
  // Research keeps its state in these folders. None of it ran.
  expect(existsSync(join(home, ".local", "share", "last30days"))).toBe(false)
  expect(existsSync(join(home, ".config", "last30days"))).toBe(false)

  if (withCodex) {
    await disconnect("last30days")
    await expect(research).toContainText(/Missing.*Install/, SLOW)
    await choose("Claude Code")
    await expect(research).toContainText(/5\.0\.1.*Ready.*Test/, SLOW)
    await expect(row(window, "codex")).toContainText("Installed")
  }
  await disconnect("last30days")
  await expect(research).toContainText(/Missing.*Install/, SLOW)
})

test("#16 to #18 both real agents ask Treg for two free permissions and call nothing", async () => {
  await trustTreg()
  await open()
  await servePublishers(app, await recordedPublishers())
  const openedByWorkbench = await recordBrowser(app)
  const treg = row(window, "treg")
  for (const [name, agent] of agents) {
    await choose(name)
    await expect(treg).toContainText(/Disconnected.*Connect/, SLOW)
    const pages = async () => agent === "codex"
      ? openedByWorkbench()
      : existsSync(`${browser}.opened`) ? (await readFile(`${browser}.opened`, "utf8")).trim().split("\n") : []
    const ask = async (count: number) => {
      await treg.getByRole("button", { name: "Connect" }).click()
      await expect.poll(async () => (await pages()).length, SLOW).toBe(count)
      return new URL((await pages())[count - 1] ?? "")
    }
    await ask(1)
    await treg.getByRole("button", { name: "Cancel" }).click()
    await expect(treg).toContainText(/Cancelled.*Connect/, SLOW)

    const page = await ask(2)
    expect(page.origin).toBe("https://treg.to")
    expect(page.searchParams.get("scope")).toBe("treg:catalog treg:read")
    await window.screenshot({ path: shot(`treg-connecting-${agent}`) })
    await visit(page.href)
    await expect(treg).toContainText(/Ready.*Test/, SLOW)
    await expect(treg).toContainText("Search the catalog and its prices")
    const check = async () => {
      await treg.getByRole("button", { name: "Test" }).click()
      await expect(treg).toContainText("Testing…")
    }
    await check()
    await expect(treg).toContainText(/Ready.*Test/, SLOW)
    await window.screenshot({ path: shot(`treg-ready-${agent}`) })

    // The agent keeps a permission Treg took back, so Connect has to ask for a new one.
    await visit("https://treg.to/test/revoke")
    await check()
    await expect(treg).toContainText("Treg no longer accepts this connection.", SLOW)
    const renewed = await ask(3)
    expect(renewed.searchParams.get("scope")).toBe("treg:catalog treg:read")
    await visit(renewed.href)
    await expect(treg).toContainText(/Ready.*Test/, SLOW)
    await check()
    await expect(treg).toContainText(/Ready.*Test/, SLOW)
  }

  if (withCodex) {
    await disconnect("treg")
    await expect(treg).toContainText(/Disconnected.*Connect/, SLOW)
    expect(await readFile(join(home, ".codex", "config.toml"), "utf8")).not.toContain("treg")
    // Codex still holds its permission on Linux. The next connection asks for a limited one all the same.
    await treg.getByRole("button", { name: "Connect" }).click()
    await expect.poll(async () => (await openedByWorkbench()).length, SLOW).toBe(4)
    const again = new URL((await openedByWorkbench())[3] ?? "")
    expect(again.searchParams.get("scope")).toBe("treg:catalog treg:read")
    await visit(again.href)
    await expect(treg).toContainText(/Ready.*Test/, SLOW)
    await expect(treg).toContainText("Search the catalog and its prices")
    await disconnect("treg")
    await expect(treg).toContainText(/Disconnected.*Connect/, SLOW)
    await choose("Claude Code")
  }
  await treg.getByRole("button", { name: "Test" }).click({ ...SLOW })
  await expect(treg).toContainText("Testing…")
  await expect(treg).toContainText(/Ready.*Test/, SLOW)
  await disconnect("treg")
  await expect(treg).toContainText(/Disconnected.*Connect/, SLOW)

  const requests = (await readFile("/srv/treg/requests", "utf8")).trim().split("\n")
  expect(requests).toContain("POST /mcp/ tools/list")
  expect(requests.filter(request => request.includes("tools/call") || request.includes("treg:call"))).toEqual([])
  // Claude Code keeps its file, without the permission that was taken back.
  const credentials = join(home, ".claude", ".credentials.json")
  expect(await readFile(credentials, "utf8")).not.toMatch(/treg|token-\d/)
  // Codex keeps its permission on Linux, so the next tests start without it.
  for (const file of [credentials, join(home, ".codex", ".credentials.json"), browser, `${browser}.opened`]) await rm(file, { force: true })
})

test("#17 both real agents name a key Treg refuses, and Disconnect removes it", async () => {
  await trustTreg()
  const config = join(home, ".codex", "config.toml")
  if (withCodex) await writeFile(config, `${await readFile(config, "utf8")}\n[mcp_servers.treg]\nurl = "https://treg.to/mcp/"\nhttp_headers = { Authorization = "Bearer refused" }\n`)
  await run(join(home, ".local", "bin", "claude"), ["mcp", "add", "-s", "user", "-t", "http", "treg", "https://treg.to/mcp/", "-H", "Authorization: Bearer refused"])
  await open()
  const treg = row(window, "treg")
  for (const [name, agent] of agents) {
    await choose(name)
    await expect(treg).toContainText(/Disconnected.*Connect/, SLOW)
    await expect(treg).toContainText("Uses a saved key, which can spend your Treg balance")
    await treg.getByRole("button", { name: "Connect" }).click()
    await expect(treg).toContainText("The Treg key saved in this profile doesn't work. Disconnect Treg first, then connect it again.", SLOW)
    await window.screenshot({ path: shot(`treg-key-refused-${agent}`) })
    await disconnect("treg")
    await expect(treg).toContainText(/Disconnected.*Connect/, SLOW)
    await expect(treg).toContainText("Search the catalog and its prices")
  }
  if (withCodex) expect(await readFile(config, "utf8")).not.toContain("refused")
  await rm(browser, { force: true })
})
