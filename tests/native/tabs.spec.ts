import { execFile } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import type { ElectronApplication, Page } from "@playwright/test"

import { openSite } from "../e2e/agent-session.ts"
import { expect, openTab, POWERSHELL, screen, siteOf, tabs, test } from "../e2e/workbench.ts"
import type { Computer } from "../fixtures/computer.ts"
import { Model } from "../fixtures/model.ts"
import { OTHER_MEMBER } from "../fixtures/product-realm.ts"
import { usageOf } from "./usage.ts"

/** Copies of the real programs. Never name an installed one: Claude Code updates the program it was started from. */
const REAL = { claude: process.env["WORKBENCH_REAL_CLAUDE"], codex: process.env["WORKBENCH_REAL_CODEX"] }
test.skip(process.platform !== "win32" || REAL.claude === undefined || REAL.codex === undefined, "Name copies in WORKBENCH_REAL_CLAUDE and WORKBENCH_REAL_CODEX")

const PROJECT = "11111111-1111-4111-8111-111111111111"
const ENTRY = "22222222-2222-4222-8222-222222222222"
const FOLDERS = ["one", "two", "three", "four"]
/** Longer than the gap between keys that Codex still counts as one paste. */
const PASTE_BURST_MS = 500
const shot = (name: string) => `artifacts/screens/${name}.png`

let model: Model
test.beforeEach(async () => { model = await Model.start() })
test.afterEach(() => model.stop())

/** Puts the real programs on the member's PATH, with a profile that is past every first question and has a status line. */
async function settle(computer: Computer): Promise<Record<string, string>> {
  for (const [command, file = ""] of Object.entries(REAL)) await computer.provideReal(command, file)
  const folders = [computer.home, ...FOLDERS.map(name => join(computer.home, name))]
  for (const name of FOLDERS) await computer.folder(name)
  const line = join(computer.home, "status.mjs")
  await writeFile(line, "let text = ''\nprocess.stdin.on('data', data => { text += data }).on('end', () => console.log(`MY STATUS LINE ${JSON.parse(text).workspace.current_dir.split(/[\\\\/]/).at(-1)}`))\n")
  const claude = join(computer.home, ".claude")
  await writeFile(join(claude, ".claude.json"), JSON.stringify({
    hasCompletedOnboarding: true, theme: "dark", projects: Object.fromEntries(folders.map(folder => [folder.replaceAll("\\", "/"), { hasTrustDialogAccepted: true }])),
  }))
  await writeFile(join(claude, "settings.json"), JSON.stringify({
    permissions: { defaultMode: "default", allow: ["mcp__mentat__list_work_items"] }, tui: "fullscreen",
    statusLine: { type: "command", command: `"${process.execPath.replaceAll("\\", "/")}" "${line.replaceAll("\\", "/")}"` },
  }))
  await writeFile(join(computer.home, ".codex", "config.toml"), [
    "model = \"gpt-5.4\"", "model_provider = \"scripted\"", "approval_policy = \"on-request\"", "sandbox_mode = \"danger-full-access\"", "check_for_update_on_startup = false",
    "[model_providers.scripted]", "name = \"scripted\"", `base_url = "${model.address}/v1"`, "wire_api = \"responses\"", "env_key = \"SCRIPTED_KEY\"",
    ...folders.flatMap(folder => [`[projects.'${folder.toLowerCase()}']`, "trust_level = \"trusted\""]),
  ].join("\n"))
  await writeFile(join(computer.home, ".codex", "auth.json"), JSON.stringify({ OPENAI_API_KEY: "untried" }))
  return {
    ANTHROPIC_BASE_URL: model.address, ANTHROPIC_AUTH_TOKEN: "untried", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_TOOL_SEARCH: "false",
    SCRIPTED_KEY: "untried", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1",
  }
}

const status = (window: Page) => window.locator(".status [role=status]")
const tab = (window: Page, name: RegExp) => tabs(window).getByRole("button", { name }).first()

/** Brings a tab to the front and waits for it, because only then the keyboard is there. */
async function goTo(window: Page, name: RegExp): Promise<void> {
  await tab(window, name).click()
  await expect(tab(window, name)).toHaveAttribute("aria-pressed", "true")
}

async function openIn(app: ElectronApplication, window: Page, folder: string, name: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [chosen] })
  }, folder)
  await openTab(window, name, { picked: folder })
  await expect(status(window)).toHaveText(`${name} ready`)
}

/** Claude Code offers its auto mode once for each profile. This keeps what the settings say, and then the status line is there. */
async function settleOffer(window: Page, folder: string): Promise<void> {
  const terminal = screen(window, "Claude Code terminal")
  await expect(async () => {
    const text = await terminal.innerText()
    if (/❯\s*No, keep manual mode/.test(text)) await window.keyboard.press("Enter")
    else if (text.includes("auto mode as my default")) await window.keyboard.press("Escape")
    await expect(terminal).toContainText(`MY STATUS LINE ${folder}`, { timeout: 2000 })
  }).toPass()
}

/** Waits for the agent's own prompt before anything is typed, so no key ever answers another question. */
async function say(window: Page, name: string, text: string): Promise<void> {
  const terminal = screen(window, `${name} terminal`)
  await expect(terminal).toContainText(name === "Codex" ? "Ask Codex to do anything" : "❯")
  await expect(terminal).not.toContainText(/auto mode as my default|Do you want|sandbox/)
  await window.getByRole("region", { name: `${name} terminal` }).getByRole("textbox").focus()
  await window.keyboard.type(text, { delay: 20 })
  await expect(terminal).toContainText(text)
  // Codex on Windows takes keys that come close after each other as a paste, and an Enter in a paste as a new line.
  if (name === "Codex") await window.waitForTimeout(PASTE_BURST_MS)
  await window.keyboard.press("Enter")
}

test("#10 four real sessions of both agents work at once with the member's own profile, through a switch of the account and a crash", async ({ computer, products, start }) => {
  const env = await settle(computer)
  const { mentat } = products
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: ["Solo developers"] }]
  mentat.records.set(ENTRY, { title: "Solo developers" })
  model.inputs.set("list_work_items", { request: { projectId: PROJECT } })
  model.inputs.set("update_entry", { request: { projectId: PROJECT, entryId: ENTRY, title: "Solo" } })
  const { app, window } = await start(env)
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  const program = app.process().pid ?? 0

  const usage = [{ tab: "none", ...await usageOf(program) }]
  const plan = [["Claude Code", "one"], ["Codex", "two"], ["Claude Code", "three"], ["Codex", "four"]] as const
  for (const [name, folder] of plan) {
    await openIn(app, window, join(computer.home, folder), name)
    const terminal = screen(window, `${name} terminal`)
    if (name === "Claude Code") {
      await settleOffer(window, folder)
      await window.screenshot({ path: shot(`real-status-line-${folder}`) })
    }
    await say(window, name, "call mentat list_work_items")
    await expect(status(window)).toHaveText(`${name} ready`)
    await expect(terminal).toContainText("Done.")
    usage.push({ tab: `${name} in ${folder}`, ...await usageOf(program) })
  }
  console.log("memory and processor use", JSON.stringify(usage, undefined, 1))
  expect(mentat.calls.filter(({ tool }) => tool === "list_work_items")).toHaveLength(4)

  // Two of them wait for their model while the member switches the account on the site.
  const release = model.hold()
  for (const [name, folder] of [["Codex", "two"], ["Claude Code", "three"]] as const) {
    await goTo(window, new RegExp(`^${name} in ${folder}`))
    await say(window, name, "call mentat list_work_items")
    await expect(status(window)).toHaveText(`${name} is working`)
  }
  await goTo(window, /^Claude Code in one/)
  await expect(tab(window, /^Codex in two, working$/)).toBeVisible()
  await expect(tab(window, /^Claude Code in three, working$/)).toBeVisible()
  await window.screenshot({ path: shot("real-tabs-working") })
  mentat.account = OTHER_MEMBER
  const site = siteOf(app, mentat)
  if (!site) throw new Error("Mentat has no view")
  await Promise.all([site.waitForEvent("load"), site.evaluate(() => { location.reload() })])
  release()
  await expect.poll(() => mentat.calls.filter(({ tool, account }) => tool === "list_work_items" && account === OTHER_MEMBER.id).length).toBe(2)
  await expect(tab(window, /^Codex in two$/)).toBeVisible()
  await expect(tab(window, /^Claude Code in three$/)).toBeVisible()

  // Behind the one on screen, an agent asks before it changes something, as its own permissions say.
  await goTo(window, /^Codex in four/)
  await say(window, "Codex", "call mentat update_entry")
  await expect(status(window)).toHaveText("Codex needs an answer")
  await goTo(window, /^Claude Code in one/)
  await expect(tab(window, /^Codex in four, needs an answer$/)).toBeVisible()
  await window.screenshot({ path: shot("real-tabs-needs-answer") })
  expect(mentat.records.get(ENTRY)?.title).toBe("Solo developers")
  await goTo(window, /^Codex in four/)
  await expect(screen(window, "Codex terminal")).toContainText(/1\. Allow/)
  await window.keyboard.press("Enter")
  await expect.poll(() => mentat.records.get(ENTRY)?.title).toBe("Solo")

  // A crash ends one agent, and its tab goes on with the shell.
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command",
    `(Get-CimInstance Win32_Process -Filter "Name='claude.exe'" | Where-Object { $_.ExecutablePath -eq '${REAL.claude?.replaceAll("/", "\\") ?? ""}' -and $_.CommandLine -like '*${computer.data}*' } | Sort-Object CreationDate).ProcessId`])
  const [, third] = stdout.trim().split(/\s+/).map(Number)
  if (!third) throw new Error(`The second Claude Code isn't running: ${stdout}`)
  process.kill(third, "SIGKILL")
  await expect(tab(window, new RegExp(`^${POWERSHELL} in three, ended$`))).toBeVisible()
  await goTo(window, /^Claude Code in one/)
  await say(window, "Claude Code", "call mentat list_work_items")
  await expect.poll(() => mentat.calls.filter(({ tool, account }) => tool === "list_work_items" && account === OTHER_MEMBER.id).length).toBe(3)
  await window.screenshot({ path: shot("real-tabs-after-crash") })
})

test("#11 typed in the member's own shell, the real Claude Code has its status line in both renderers", async ({ computer, start }) => {
  const env = await settle(computer)
  const { window } = await start(env)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openTab(window, POWERSHELL, "Workbench")
  const shell = screen(window, `${POWERSHELL} terminal`)
  await expect(shell).toContainText(/Workbench>\s*$/)
  // A tab starts in the Workbench folder of the home, and the folder "one" stands beside it.
  await window.keyboard.type(`cd "${join(computer.home, "one")}"\r`)
  await expect(shell).toContainText(/one>\s*$/)
  await window.keyboard.type("claude\r")
  const terminal = screen(window, "Claude Code terminal")
  await settleOffer(window, "one")
  // Claude Code starts itself again for the other renderer. Only its own sentence tells the new screen from the old one, and a key typed before is lost.
  for (const [renderer, sentence] of [["classic", "Switched back to the classic"], ["fullscreen", "Using flicker-free rendering"]] as const) {
    await say(window, "Claude Code", `/tui ${renderer}`)
    await expect(terminal).toContainText(sentence)
    await expect(status(window)).toHaveText("Claude Code ready")
    await expect(terminal).toContainText("MY STATUS LINE one")
    await window.screenshot({ path: shot(`real-status-line-${renderer}`) })
  }
  await say(window, "Claude Code", "/exit")
  await expect(status(window)).toHaveText(POWERSHELL)
  await expect(shell).toContainText(/one>\s*$/)
})
