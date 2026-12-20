import type { Page } from "@playwright/test"

import { CLAUDE_VERSION, CODEX_VERSION, recordedPublishers } from "../fixtures/publishers.ts"
import { expect, expectToFit, pointAt, recordBrowser, resize, row, screen, servePublishers, siteOf, test } from "./workbench.ts"

const shot = (name: string) => `artifacts/screens/${name}.png`
const PLUGIN = "last30days@last30days-skill"
const PYTHON = "3.13.1"
const LIMITED = "Search the catalog and its prices · Read your balance and your own tools"

const AGENTS = [
  { agent: "claude-code", name: "Claude Code", command: "claude", version: CLAUDE_VERSION },
  { agent: "codex", name: "Codex", command: "codex", version: CODEX_VERSION },
] as const

async function choose(window: Page, name: string) {
  await window.getByRole("radio", { name }).click()
  await expect(window.getByRole("heading", { name: `Optional tools for ${name}` })).toBeVisible()
}

async function disconnect(window: Page, tool: string, name: string) {
  await row(window, tool).getByRole("button", { name: /^More for / }).click()
  await window.getByRole("button", { name: "Disconnect", exact: true }).click()
  const question = window.getByRole("region", { name })
  await expect(question).toBeFocused()
  return question
}

for (const { agent, name, command, version } of AGENTS) {
  test(`#15 last30days installs once into ${name} after a runtime check`, async ({ computer, start }) => {
    await computer.install(command, { version, signedIn: true })
    await computer.provide({ python: "3.11.2", git: true })
    const { window } = await start()
    await choose(window, name)
    const research = row(window, "last30days")
    const review = window.getByRole("region", { name: "Install last30days" })
    await research.getByRole("button", { name: "Install" }).click()
    for (const text of ["Matt Van Horn", "5.0.1", "https://github.com/mvanhorn/last30days-skill/commit/38a6cfb5", "Python 3.12 or later", "Git", `${name} profile`]) {
      await expect(review).toContainText(text)
    }
    await window.screenshot({ path: shot(`review-last30days-${agent}`) })
    await review.getByRole("button", { name: "Install" }).click()
    await expect(research).toContainText("Missing prerequisites: Python 3.12 or later (this computer has Python 3.11.2). Nothing was installed.")
    await window.screenshot({ path: shot(`last30days-runtime-${agent}`) })

    await computer.provide({ python: PYTHON, git: true })
    await research.getByRole("button", { name: "Retry" }).click()
    await review.getByRole("button", { name: "Install" }).click()
    // The installation starts a dozen programs one after another.
    await expect(research).toContainText(/5\.0\.1.*Ready.*Test/, { timeout: 90_000 })
    await expect(research).toContainText("ResearchReady")
    await expect(research).toContainText("Scanner compatibilityCompatible. Mentat checked its scanner with version 4.10.0.")
    await window.screenshot({ path: shot(`last30days-ready-${agent}`) })

    // Coming back finds it instead of adding a second copy.
    await window.getByRole("button", { name: "Set up later" }).click()
    await window.getByRole("button", { name: "Settings" }).click()
    await expect(research).toContainText(/5\.0\.1.*Ready.*Test/)
    expect((await computer.calls(command)).filter(call => /plugin (install|add) /.test(call))).toHaveLength(1)
  })

  test(`#16 ${name} connects to Treg with two free permissions, and Cancel leaves nothing`, async ({ computer, start }) => {
    await computer.install(command, { version, signedIn: true })
    const { app, window } = await start()
    const opened = await recordBrowser(app)
    await servePublishers(app, await recordedPublishers())
    await choose(window, name)
    const treg = row(window, "treg")
    // What it may do and what it costs is there before anything is connected.
    await expect(treg).toContainText(/Disconnected.*Connect/)
    await expect(treg).toContainText(`Permissions${LIMITED}`)
    await expect(treg).toContainText("Connecting does not authorize spending.")
    await window.screenshot({ path: shot(`treg-disconnected-${agent}`) })

    const asksTreg = async () => {
      await treg.getByRole("button", { name: "Connect" }).click()
      await expect(treg).toContainText("Connecting…")
      if (agent === "codex") {
        await expect.poll(async () => (await opened()).at(-1)).toContain("https://treg.to/oauth/authorize")
        return new URL((await opened()).at(-1) ?? "")
      }
      const link = screen(window, "Sign in to Treg").getByText("https://treg.to/oauth/authorize")
      const { x, y } = await pointAt(window, link)
      await window.mouse.click(x, y)
      await expect.poll(async () => (await opened()).length).toBeGreaterThan(0)
      return new URL((await opened()).at(-1) ?? "")
    }
    await asksTreg()
    await window.screenshot({ path: shot(`treg-connecting-${agent}`) })
    await treg.getByRole("button", { name: "Cancel" }).click()
    await expect(treg).toContainText(/Cancelled.*Connect/)
    expect((await computer.calls(command)).filter(call => call.includes("mcp remove treg"))).toHaveLength(1)

    const page = await asksTreg()
    expect(page.searchParams.get("scope")).toBe("treg:catalog treg:read")
    await computer.approveTreg(command)
    await expect(treg).toContainText(/Ready.*Test/)
    await expect(treg).toContainText(LIMITED)
    await window.screenshot({ path: shot(`treg-ready-${agent}`) })
    const before = (await opened()).length
    await treg.getByRole("button", { name: "Check provider limits" }).click()
    await expect.poll(opened).toHaveLength(before + 1)
    expect((await opened()).at(-1)).toBe("https://treg.to/")
    expect((await computer.calls(command)).filter(call => /tool\/call|thread|turn/.test(call))).toEqual([])
  })
}

test("#16 an existing key is reused and shown as one that can spend", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, treg: "connected", tregAccess: "key" })
  const { window } = await start()
  await expect(row(window, "treg")).toContainText(/Ready.*Test/)
  await expect(row(window, "treg")).toContainText("Uses a saved key, which can spend your Treg balance")
  await expect(row(window, "treg").getByRole("button", { name: "Connect" })).toHaveCount(0)
})

test("#17 Test reports Ready or the cause with the next step, and runs only checks", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, treg: "connected" })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, treg: "connected" })
  await computer.provide({ python: PYTHON, git: true })
  await computer.addSkill(".claude", { options: ["--preflight", "--nominate-only", "--judgments", "--finalize", "--search", "--no-browser-cookies", "--save-dir", "--plan"], preflight: 0 })
  const { window } = await start()
  const asked = async (command: "claude" | "codex") => (await computer.calls(command)).length
  const checked = async (tool: string) => {
    const command = tool === "codex" ? "codex" : "claude"
    const before = await asked(command)
    await row(window, tool).getByRole("button", { name: "Test" }).click()
    // Until the agent is asked, the row can still show the state of the check before.
    await expect.poll(() => asked(command)).toBeGreaterThan(before)
    await expect(row(window, tool)).toHaveAttribute("data-status", /^(ready|failed)$/)
  }
  const tools = ["claude-code", "codex", "last30days", "treg"]
  for (const tool of tools) await expect(row(window, tool)).toContainText(/Ready.*Test/)
  for (const tool of tools) {
    await checked(tool)
    await expect(row(window, tool)).toContainText(/Ready.*Test/)
  }

  // Each cause leads to its own step.
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: false, treg: "unreachable" })
  await checked("treg")
  await expect(row(window, "treg")).toContainText("Connection failed. The agent couldn't reach Treg.")
  await expect(row(window, "treg").getByRole("button", { name: "Retry" })).toBeVisible()
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: false, treg: "needs-authentication" })
  await row(window, "treg").getByRole("button", { name: "Retry" }).click()
  await expect(row(window, "treg")).toContainText("Treg no longer accepts this connection.")
  await expect(row(window, "treg").getByRole("button", { name: "Connect" })).toBeVisible()
  await checked("claude-code")
  await expect(row(window, "claude-code")).toContainText("Claude Code is signed out.")
  await computer.provide({ git: true })
  await checked("last30days")
  await expect(row(window, "last30days")).toContainText("Missing prerequisites: Python 3.12 or later. Install it, then choose Test.")
  await expect(row(window, "last30days").getByRole("button", { name: "Retry" })).toBeVisible()
  await window.screenshot({ path: shot("tests-with-causes") })
  await row(window, "claude-code").getByRole("button", { name: "Sign in" }).click()
  await expect(window.getByRole("region", { name: "Sign in to Claude Code" })).toBeVisible()

  expect(new Set(await computer.calls("claude"))).toEqual(new Set([
    "claude --version", "claude auth status --json", "claude plugin list --json", "claude mcp get treg",
  ]))
  expect(new Set(await computer.calls("codex"))).toEqual(new Set([
    "codex --version", "codex login status", "codex app-server", "codex app-server initialize", "codex app-server initialized", "codex app-server account/read",
  ]))
  expect(new Set(await computer.runtimeCalls())).toEqual(new Set([
    "python --version", "python scripts/last30days.py --help", "python scripts/last30days.py --preflight",
  ]))
})

test("#17 a Treg server that was turned off in Codex names the cause, and Connect asks for a limited permission", async ({ computer, start }) => {
  const codex = { version: CODEX_VERSION, signedIn: true, treg: "connected", tregAccess: "unknown" } as const
  await computer.install("codex", codex)
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  await servePublishers(app, await recordedPublishers())
  await choose(window, "Codex")
  const treg = row(window, "treg")
  await expect(treg).toContainText("It may be able to spend your Treg balance")
  await expect(treg).not.toContainText("Connecting does not authorize spending.")

  await computer.install("codex", { ...codex, tregOff: true })
  await treg.getByRole("button", { name: "Test" }).click()
  await expect(treg).toContainText("Treg is turned off in Codex.")
  await expect(treg.getByRole("button", { name: "More for Treg" })).toBeVisible()
  await window.screenshot({ path: shot("treg-turned-off") })
  await treg.getByRole("button", { name: "Connect" }).click()
  await expect.poll(async () => (await opened()).length).toBe(1)
  expect(new URL((await opened())[0] ?? "").searchParams.get("scope")).toBe("treg:catalog treg:read")
  await computer.approveTreg("codex")
  await expect(treg).toContainText(/Ready.*Test/)
  await expect(treg).toContainText(LIMITED)
})

test("#16 and #17 a connection Treg took back isn't shown as ready, and Connect asks for a new one", async ({ computer, start }) => {
  const codex = { version: CODEX_VERSION, signedIn: true } as const
  await computer.install("codex", { ...codex, treg: "connected" })
  const { app, window } = await start()
  const opened = await recordBrowser(app)
  await servePublishers(app, await recordedPublishers())
  await choose(window, "Codex")
  const treg = row(window, "treg")
  await expect(treg).toContainText(/Ready.*Test/)

  await computer.install("codex", { ...codex, treg: "revoked" })
  await treg.getByRole("button", { name: "Test" }).click()
  await expect(treg).toContainText("Treg no longer accepts this connection.")
  // Reading the computer again says the same.
  await choose(window, "Claude Code")
  await choose(window, "Codex")
  await expect(treg).toContainText(/Disconnected.*Connect/)
  await treg.getByRole("button", { name: "Connect" }).click()
  await expect.poll(async () => (await opened()).length).toBe(1)
  await computer.approveTreg("codex")
  await expect(treg).toContainText(/Ready.*Test/)
})

for (const { agent, name, command, version } of AGENTS) {
  test(`#17 a key Treg refuses in ${name} names the cause and the way out`, async ({ computer, start }) => {
    await computer.install(command, { version, signedIn: true, treg: "revoked", tregAccess: "key" })
    const { window } = await start()
    await choose(window, name)
    const treg = row(window, "treg")
    await expect(treg).toContainText(/Disconnected.*Connect/)
    await expect(treg).toContainText("Uses a saved key, which can spend your Treg balance")
    await treg.getByRole("button", { name: "Connect" }).click()
    await expect(treg).toContainText("The Treg key saved in this profile doesn't work. Disconnect Treg first, then connect it again.")
    await window.screenshot({ path: shot(`treg-key-refused-${agent}`) })
    await (await disconnect(window, "treg", `Disconnect Treg from ${name}`)).getByRole("button", { name: "Disconnect" }).click()
    await expect(treg).toContainText(/Disconnected.*Connect/)
    await expect(treg).toContainText(LIMITED)
  })
}

test("#15 and #16 installed tools don't look absent while Claude Code updates itself", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, updates: "held", treg: "connected" })
  await computer.provide({ python: PYTHON, git: true })
  await computer.addSkill(".claude", { options: ["--preflight"], preflight: 0 }, "5.0.1")
  const { window } = await start()
  const rows = [row(window, "claude-code"), row(window, "last30days"), row(window, "treg")]
  for (const tool of rows) await expect(tool).toHaveAttribute("data-status", "ready")
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  await expect.poll(() => computer.has("claude"), { intervals: [50] }).toBe(false)
  await window.getByRole("button", { name: "Settings" }).click()
  // The helper's row needs no agent, so its answer shows that the checks are under way.
  await expect(row(window, "background-routines")).not.toContainText("Checking…")
  for (const tool of rows) await expect(tool).toContainText("Checking…")
  await window.screenshot({ path: shot("tools-during-update") })
  await computer.release("claude")
  for (const tool of rows) await expect(tool).toHaveAttribute("data-status", "ready")
})

test("#18 Disconnect takes a tool from one profile and leaves the other one, tabs and agents alone", async ({ computer, products, start }) => {
  products.mentat.member = "member"
  await computer.provide({ python: PYTHON, git: true })
  for (const { command, version } of AGENTS) await computer.install(command, { version, signedIn: true, plugins: [PLUGIN], treg: "connected" })
  const { app, window } = await start()
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  const tab = window.getByRole("button", { name: "Mentat", exact: true })
  await expect(tab).toHaveAttribute("aria-pressed", "true")
  await window.getByRole("button", { name: "Settings" }).click()
  const treg = row(window, "treg")
  const research = row(window, "last30days")
  await expect(treg).toContainText(/Ready.*Test/)

  const question = await disconnect(window, "treg", "Disconnect Treg from Claude Code")
  await expect(question).toContainText("Removes Treg from your Claude Code profile")
  await window.screenshot({ path: shot("disconnect-treg") })
  await window.keyboard.press("Escape")
  await expect(question).toBeHidden()
  await expect(treg.getByRole("button", { name: "Test" })).toBeFocused()
  expect((await computer.calls("claude")).some(call => call.includes("logout"))).toBe(false)

  await (await disconnect(window, "treg", "Disconnect Treg from Claude Code")).getByRole("button", { name: "Disconnect" }).click()
  await expect(treg).toContainText(/Disconnected.*Connect/)
  await (await disconnect(window, "last30days", "Disconnect last30days from Claude Code")).getByRole("button", { name: "Disconnect" }).click()
  await expect(research).toContainText(/Missing.*Install/)
  await expect(treg.getByRole("button", { name: /^More for / })).toHaveCount(0)
  await window.screenshot({ path: shot("disconnected") })

  // A question about one profile is never carried over to the other one.
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, treg: "connected" })
  await choose(window, "Codex")
  await choose(window, "Claude Code")
  await disconnect(window, "treg", "Disconnect Treg from Claude Code")
  await choose(window, "Codex")
  await expect(treg).toContainText(/Ready.*Test/)
  await expect(window.getByRole("region", { name: /^Disconnect/ })).toHaveCount(0)
  await expect(research).toContainText("5.0.1")
  for (const { agent } of AGENTS) await expect(row(window, agent)).toContainText("Ready")
  expect((await computer.calls("codex")).filter(call => /remove|logout|uninstall/.test(call))).toEqual([])
  await expect(window.getByRole("button", { name: "Continue" })).toBeEnabled()
  await window.getByRole("button", { name: "Back to Workspace" }).click()
  await expect(tab).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Product page")
})

test("the optional tools stay readable and reachable at every width", async ({ computer, start }) => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, treg: "connected" })
  await computer.provide({ python: PYTHON, git: true })
  await computer.addSkill(".claude", { options: ["--preflight", "--search"], preflight: 0 })
  const { app, window } = await start()
  await expect(row(window, "last30days")).toContainText("Not compatible.")
  for (const [width, height] of [[1440, 900], [1586, 992], [1280, 720], [1920, 1080], [390, 844]] as const) {
    await resize(app, window, width, height)
    await expectToFit(window)
    const more = row(window, "treg").getByRole("button", { name: "More for Treg" })
    await more.focus()
    await window.keyboard.press("Enter")
    await expect(window.getByRole("button", { name: "Disconnect", exact: true })).toBeInViewport({ ratio: 1 })
    await window.screenshot({ path: shot(`optional-tools-${width}`) })
    await window.keyboard.press("Escape")
    await expect(more).toBeFocused()
  }
})
