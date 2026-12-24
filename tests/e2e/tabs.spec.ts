import { existsSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { join } from "node:path"

import type { ElectronApplication, Page } from "@playwright/test"

import type { Computer } from "../fixtures/computer.ts"
import { OTHER_MEMBER } from "../fixtures/product-realm.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"
import { openSite, textOf } from "./agent-session.ts"
import { send } from "./host-messages.ts"
import { expect, leave, openSettings, openTab, POWERSHELL, pressTabKey, resize, screen, siteOf, tabs, terminalText, test, views } from "./workbench.ts"

const PROJECT = { id: "11111111-1111-4111-8111-111111111111", name: "Workbench" }
const ENTRY = "22222222-2222-4222-8222-222222222222"
const shot = (name: string) => `artifacts/screens/${name}.png`
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function bothAgents(computer: Computer): Promise<void> {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
}

/** Opens a tab in another folder, which the member picks in the system's own window. */
async function openIn(app: ElectronApplication, window: Page, folder: string, what: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [chosen] })
  }, folder)
  await openTab(window, what, { picked: folder })
}

const marked = (window: Page, name: string | RegExp) => tabs(window).getByRole("button", { name }).first()
/** Brings a tab to the front and waits for it, because the keyboard goes there with it. */
async function press(window: Page, name: string): Promise<void> {
  const tab = marked(window, new RegExp(`^${name}`))
  await tab.click()
  await expect(tab).toHaveAttribute("aria-pressed", "true")
}

test("#10 four sessions of both agents work in four folders at once, through a switch of the account and a crash", async ({ computer, products, start }) => {
  await bothAgents(computer)
  const { mentat } = products
  mentat.projects = [{ ...PROJECT, records: ["Solo developers"] }]
  mentat.records.set(ENTRY, { title: "Solo developers" })
  const { app, window } = await start()
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")

  const plan = [["claude", "Claude Code", "one"], ["codex", "Codex", "two"], ["claude", "Claude Code", "three"], ["codex", "Codex", "four"]] as const
  const folders = new Map<string, string>()
  for (const [, name, folder] of plan) {
    folders.set(folder, await computer.folder(folder))
    await openIn(app, window, folders.get(folder) ?? "", name)
    await expect.poll(() => terminalText(window, name)).toContain(join(computer.home, folder))
    await expect(screen(window, `${name} terminal`)).toContainText("> ")
    await window.keyboard.type(`I am ${folder}\r`)
    await expect(screen(window, `${name} terminal`)).toContainText(`you said I am ${folder}`)
  }
  await expect(tabs(window).locator(".session")).toHaveText(["one", "two", "three", "four"])
  await window.screenshot({ path: shot("tabs-four") })
  // Each has tools and secrets of its own.
  await expect.poll(async () => (await readdir(join(computer.data, "sessions"))).filter(name => !name.endsWith(".tab"))).toHaveLength(4)
  const ask = (command: "claude" | "codex", folder: string, tool: string, input?: object) => computer.ask(command, tool, input, folders.get(folder))
  const read = (command: "claude" | "codex", folder: string) => ask(command, folder, "mentat_list_work_items", { request: { projectId: PROJECT.id } })
  for (const [command, , folder] of plan) expect(textOf(await read(command, folder))).toContain("Solo developers")

  // The member looks at the first tab. The last one changes a record, and the site stays where it is.
  await press(window, "Claude Code in one")
  await expect(screen(window, "Claude Code terminal")).toContainText("you said I am one")
  const site = siteOf(app, mentat)
  const pageNow = () => site?.evaluate(() => [location.href, performance.timeOrigin])
  const before = await pageNow()
  expect((await ask("codex", "four", "mentat_update_entry", { request: { projectId: PROJECT.id, entryId: ENTRY, title: "Solo" } })).isError).toBeFalsy()
  await expect(marked(window, "Codex in four, changed something")).toBeVisible()
  expect(textOf(await ask("codex", "four", "current_view"))).toContain("The member is looking at another tab of the console")
  expect(textOf(await ask("codex", "four", "show", { webUrl: mentat.addressOf(ENTRY) }))).toContain("The record waits in the list of this tab")
  expect(await pageNow()).toEqual(before)
  await expect(window.getByRole("list", { name: /^Messages of / })).toHaveCount(0)
  await window.screenshot({ path: shot("tabs-changed-behind") })
  // The session on screen uses the page as before.
  expect(textOf(await ask("claude", "one", "current_view"))).toContain("Mentat")

  // Two of them are at work while the member switches the account on the site.
  for (const [name, folder] of [["Codex", "two"], ["Claude Code", "three"]] as const) {
    await press(window, `${name} in ${folder}`)
    await window.keyboard.type("work\r")
    await expect(marked(window, `${name} in ${folder}, working`)).toBeVisible()
  }
  mentat.account = OTHER_MEMBER
  if (!site) throw new Error("Mentat has no view")
  await Promise.all([site.waitForEvent("load"), site.evaluate(() => { location.reload() })])
  const answers = await Promise.all([read("codex", "two"), read("claude", "three")])
  for (const answer of answers) {
    expect(textOf(answer)).toContain("The member switched the Mentat account in Workbench from member@example.test to other@example.test.")
    expect(textOf(answer)).toContain("Solo developers")
  }
  // Each session hears of it once, and the others at their own next call.
  expect(textOf(await read("codex", "two"))).not.toContain("switched")
  expect(textOf(await read("claude", "one"))).toContain("The member switched the Mentat account")

  // One of them crashes. The member is back at the shell of that tab, and the others go on.
  const sessions = [...await computer.sessions("claude"), ...await computer.sessions("codex")]
  const pidOf = (folder: string) => sessions.find(session => session.folder === folders.get(folder))?.pid ?? 0
  await press(window, "Codex in two")
  process.kill(pidOf("three"), "SIGKILL")
  await expect(marked(window, / in three, ended$/)).toBeVisible()
  await window.screenshot({ path: shot("tabs-crashed-behind") })
  expect(["one", "two", "four"].map(folder => alive(pidOf(folder)))).toEqual([true, true, true])
  expect(textOf(await read("codex", "two"))).toContain("Solo developers")
  await marked(window, / in three, ended$/).click()
  await expect(tabs(window).locator("i.ended")).toHaveCount(0)
  // A killed program leaves its terminal as it was, and the plain sh of Linux then knows only this key as Enter.
  await window.keyboard.type("claude")
  await window.keyboard.press(process.platform === "linux" ? "Control+J" : "Enter")
  await expect(marked(window, "Claude Code in three")).toBeVisible()
  await expect.poll(async () => (await computer.sessions("claude")).length).toBe(3)
  expect(textOf(await read("claude", "three"))).toContain("Solo developers")

  // Back in the last tab, its change is one press away, and nothing is said about it any more.
  await press(window, "Codex in four")
  await expect(marked(window, "Codex in four")).toHaveAttribute("aria-pressed", "true")
  await expect(screen(window, "Codex terminal")).toContainText("you said I am four")
  await window.getByRole("list", { name: /^Messages of / }).getByRole("button", { name: "Solo", exact: true }).click()
  await expect.poll(() => siteOf(app, mentat)?.url()).toBe(mentat.addressOf(ENTRY))
  await expect(window.locator(".thread path")).toHaveAttribute("d", /^M/)
  await window.screenshot({ path: shot("tabs-shown-later") })
  // The line belongs to this tab alone, and is there again when the member comes back.
  await press(window, "Claude Code in one")
  await expect(window.locator(".thread path")).toHaveCount(0)
  await press(window, "Codex in four")
  await expect(window.locator(".thread path")).toHaveAttribute("d", /^M/)

  const last = [...await computer.sessions("claude"), ...await computer.sessions("codex")].map(({ pid }) => pid)
  await leave(app)
  await expect.poll(() => last.filter(alive)).toEqual([])
  expect(await readdir(join(computer.data, "sessions"))).toEqual([])
})

test("#10 a folder picked with Other folder… stays chosen, although the system's window took the focus from the list", async ({ computer, start }) => {
  await bothAgents(computer)
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await openIn(app, window, await computer.folder("one"), "Claude Code")
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  const picked = await computer.folder("picked")
  // The system's folder window takes the focus from Workbench while it is open, as on Windows.
  await app.evaluate(({ BrowserWindow, dialog }, chosen) => {
    dialog.showOpenDialog = async () => {
      await BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript("window.dispatchEvent(new Event('blur'))")
      await new Promise(resolve => setTimeout(resolve, 200))
      return { canceled: false, filePaths: [chosen] }
    }
  }, picked)
  await window.getByRole("button", { name: "New tab" }).click()
  // Workbench's own folder comes first and is chosen, with its whole path, before the folders used before.
  const first = window.locator(".popup .new-tab label").first()
  await expect(first).toContainText(join(computer.home, "Workbench"))
  await expect(first.getByRole("radio")).toBeChecked()
  await expect(window.locator(".popup .new-tab label").nth(1)).toContainText(join(computer.home, "one"))
  await window.locator(".popup .new-tab").getByRole("button", { name: "Other folder…" }).click()
  const list = window.locator(".popup .new-tab")
  await expect(list.getByRole("radio", { name: /^picked\b/ })).toBeChecked()
  await list.getByRole("button", { name: "Codex", exact: true }).click()
  await expect(marked(window, /^Codex in picked/)).toBeVisible()
  await expect.poll(async () => (await computer.sessions("codex")).map(({ folder }) => folder)).toContain(picked)
})

test("#10 closing a tab asks only while its agent works, and ends only that tab", async ({ computer, start }) => {
  await bothAgents(computer)
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  const claude = screen(window, "Claude Code terminal")
  for (const [name, folder] of [["Claude Code", "one"], ["Codex", "two"], ["Claude Code", "three"]] as const) {
    await openIn(app, window, await computer.folder(folder), name)
    await expect(screen(window, `${name} terminal`)).toContainText("> ")
  }
  const [first, third] = (await computer.sessions("claude")).map(({ pid }) => pid)
  const [second] = (await computer.sessions("codex")).map(({ pid }) => pid)
  const question = window.getByRole("alertdialog", { name: "Close tab" })

  await window.keyboard.type("work\r")
  await expect(window.locator(".status [role=status]")).toHaveText("Claude Code is working")
  await tabs(window).getByRole("button", { name: "Close Claude Code in three" }).click()
  await expect(question).toContainText("Claude Code is still working in three. Closing the tab ends it.")
  await window.screenshot({ path: shot("tabs-close-question") })
  await question.getByRole("button", { name: "Keep it open" }).click()
  await expect(question).toHaveCount(0)
  expect(alive(third ?? 0)).toBe(true)

  // Waiting for an answer is work too. A tab behind another one comes to the front with the question.
  await window.keyboard.type("ask\r")
  await expect(window.locator(".status [role=status]")).toHaveText("Claude Code needs an answer")
  await press(window, "Codex in two")
  await expect(marked(window, "Claude Code in three, needs an answer")).toBeVisible()
  await window.screenshot({ path: shot("tabs-needs-answer") })
  await tabs(window).getByRole("button", { name: "Close Claude Code in three" }).click()
  await expect(question).toBeVisible()
  await expect(marked(window, /^Claude Code in three/)).toHaveAttribute("aria-pressed", "true")
  await question.getByRole("button", { name: "Close tab" }).click()
  await expect(tabs(window).locator(".session")).toHaveText(["one", "two"])
  await expect.poll(() => alive(third ?? 0)).toBe(false)

  // An agent at rest goes without a question, and the other one never notices.
  await expect(marked(window, "Codex in two")).toHaveAttribute("aria-pressed", "true")
  await pressTabKey(app, "W", "shift")
  await expect(tabs(window).locator(".session")).toHaveText(["one"])
  await expect.poll(() => alive(second ?? 0)).toBe(false)
  expect(alive(first ?? 0)).toBe(true)
  await window.keyboard.type("still here\r")
  await expect(claude).toContainText("you said still here")
  await pressTabKey(app, "W", "shift")
  await expect(window.getByRole("heading", { name: "Open a tab" })).toBeVisible()
  await expect.poll(() => alive(first ?? 0)).toBe(false)
})

test("#10 the keys of Windows Terminal open, change and close tabs, also while a site has the keyboard", async ({ computer, products, start }) => {
  await bothAgents(computer)
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  // Without a tab the list stands in the console already.
  await pressTabKey(app, "T", "shift")
  await expect(window.locator(".console .new-tab").getByRole("button", { name: "Claude Code" })).toBeFocused()
  await window.keyboard.press("Enter")
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  const list = window.locator(".popup .new-tab")
  await pressTabKey(app, "T", "shift")
  await expect(list.getByRole("button", { name: "Claude Code" })).toBeFocused()
  await window.screenshot({ path: shot("tabs-new"), animations: "disabled" })
  await list.getByRole("button", { name: "Codex" }).click()
  await expect(list).toHaveCount(0)
  await expect(screen(window, "Codex terminal")).toContainText("> ")
  const active = () => tabs(window).locator("[aria-pressed=true]").getAttribute("aria-label")
  await pressTabKey(app, "Tab")
  await expect.poll(active).toMatch(/^Claude Code/)
  await pressTabKey(app, "Tab")
  await expect.poll(active).toMatch(/^Codex/)
  // The terminal has the keyboard after every change.
  await window.keyboard.type("typed at once\r")
  await expect(screen(window, "Codex terminal")).toContainText("you said typed at once")

  await app.evaluate(({ BrowserWindow }) => {
    const [view] = BrowserWindow.getAllWindows()[0]?.contentView.children ?? []
    if (view && "webContents" in view) (view.webContents as Electron.WebContents).focus()
  })
  await pressTabKey(app, "Tab", "shift", "mentat")
  await expect.poll(active).toMatch(/^Claude Code/)
  // From another screen a key leads to the console.
  await openSettings(window)
  await pressTabKey(app, "Tab")
  await expect.poll(active).toMatch(/^Codex/)
  // The site's view comes back a moment after the console.
  await expect.poll(async () => (await views(app)).some(({ visible }) => visible)).toBe(true)
})

test("#10 tabs that don't fit a narrow console are announced at the side where they are, and one press brings each into view", async ({ computer, start }) => {
  await bothAgents(computer)
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  for (const what of ["Claude Code", "Codex", "Claude Code"]) await openTab(window, what)
  const strip = tabs(window)
  const inView = async (at: number) => strip.locator(".session").nth(at).evaluate(tab => {
    const [own, view] = [tab.getBoundingClientRect(), (tab.parentElement as HTMLElement).getBoundingClientRect()]
    return own.left >= view.left - 1 && own.right <= view.right + 1
  })
  await resize(app, window, 1440, 900)
  await expect(window.getByRole("button", { name: /more tabs? (before|after)/ })).toHaveCount(0)
  await resize(app, window, 390, 844)
  await press(window, "Claude Code")
  const before = window.getByRole("button", { name: /^\d more tabs? before$/ })
  const after = window.getByRole("button", { name: /^\d more tabs? after$/ })
  await window.screenshot({ path: shot("tabs-narrow") })
  // The tab on screen is whole, and the strip says where the others are.
  expect(await inView(0)).toBe(true)
  await expect(before).toHaveCount(0)
  await expect(after).toHaveAccessibleName("2 more tabs after")
  await expect(async () => {
    if (await after.count()) await after.click()
    expect(await inView(2)).toBe(true)
  }).toPass()
  await expect(after).toHaveCount(0)
  await expect(before).toBeVisible()
  await before.click()
  await expect(async () => {
    if (await before.count()) await before.click()
    expect(await inView(0)).toBe(true)
  }).toPass()
})

test("#10 every tab in view shows enough of its folder to tell it from the others, and the arrows count the rest", async ({ computer, start }) => {
  await bothAgents(computer)
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  const plan = [["Claude Code", "Workbench"], ["Codex", "two"], ["Claude Code", "three"], ["Codex", "four"], ["Claude Code", "five"], ["Codex", "six"], ["Claude Code", "seven"]] as const
  for (const [index, [what, folder]] of plan.entries()) {
    await openIn(app, window, await computer.folder(folder), what)
    await expect(tabs(window).locator(".session")).toHaveCount(index + 1)
    await expect(window.locator(".popup")).toHaveCount(0)
  }
  // The words that a tab in view shows of its folder: the whole name, or its first letters and "…".
  const readable = (letters: number) => tabs(window).locator(".session span").evaluateAll((names, count) => names.flatMap(name => {
    const [own, view] = [name.getBoundingClientRect(), (name.closest(".sessions") as HTMLElement).getBoundingClientRect()]
    if (own.right < view.left || own.left > view.right) return []
    const start = document.createElement("span")
    start.textContent = `${(name.textContent ?? "").slice(0, count)}…`
    start.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap"
    name.after(start)
    const needs = start.getBoundingClientRect().width
    start.remove()
    return name.clientWidth + 0.5 >= Math.min(needs, name.scrollWidth) ? [] : [`${name.textContent} shows ${name.clientWidth} of ${Math.round(needs)} px`]
  }), letters)
  // A narrow window has room for fewer letters.
  for (const [width, height, letters] of [[1280, 800, 4], [560, 800, 3], [390, 844, 3]] as const) {
    await resize(app, window, width, height)
    await expect.poll(() => readable(letters), { message: `at ${width} px` }).toEqual([])
    // One whole tab still has room.
    const [room, widest] = await tabs(window).evaluate(strip => [strip.clientWidth, Math.max(...[...strip.querySelectorAll(".session")].map(tab => tab.getBoundingClientRect().width))])
    expect(room, `the strip at ${width} px`).toBeGreaterThanOrEqual(widest - 1)
    await window.screenshot({ path: shot(`tabs-names-${width}`) })
  }
  const after = window.getByRole("button", { name: /^\d more tabs? after$/ })
  await tabs(window).locator(".session").first().getByRole("button").first().click()
  const hidden = (await after.getAttribute("aria-label"))?.split(" ")[0]
  await expect(after).toHaveText(hidden ?? "none")
})

test("#10 the list for a new tab says in a narrow window too that a shell's agents aren't connected", async ({ computer, start }) => {
  await bothAgents(computer)
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await resize(app, window, 390, 844)
  await send(app, { type: "shells", home: computer.home, start: join(computer.home, "Workbench"), shells: [
    { id: "powershell", label: "PowerShell", connects: true },
    { id: "wsl:Ubuntu", label: "Ubuntu (WSL)", connects: false },
    { id: "wsl:Ubuntu-22.04", label: "Ubuntu-22.04 (WSL)", connects: false },
  ] })
  const list = window.locator(".console .new-tab")
  await expect(list.getByRole("button", { name: /Ubuntu-22\.04/ })).toBeVisible()
  await window.screenshot({ path: shot("new-tab-narrow") })
  // A hint is whole. A folder's path that doesn't fit beside its name has a line of its own.
  const cut = await list.locator("small").evaluateAll(hints => hints.flatMap(hint => {
    const row = hint.parentElement as HTMLElement
    if (hint.scrollWidth <= hint.clientWidth + 1) return []
    if (row.closest("label") && hint.getBoundingClientRect().width >= row.clientWidth - 24) return []
    return [`${hint.textContent} shows ${hint.clientWidth} of ${hint.scrollWidth} px`]
  }))
  expect(cut).toEqual([])
  await expect(list.locator("small", { hasText: "Agents there aren’t connected" })).toHaveCount(2)
})

test("#10 a shell tab is the member's own terminal, and an agent typed there is connected like any other", async ({ computer, products, start }) => {
  await bothAgents(computer)
  products.mentat.projects = [{ ...PROJECT, records: ["Solo developers"] }]
  const { app, window } = await start()
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  const shells = process.platform === "win32"
    ? [{ name: POWERSHELL, variable: "$env:" }, { name: "Command Prompt", variable: "%" }, ...existsSync("C:\\Program Files\\Git\\bin\\bash.exe") ? [{ name: "Git Bash", variable: "$" }] : []]
    : [{ name: "sh", variable: "$" }]
  // A tab of a member who chose no folder starts in Workbench's own.
  await computer.folder(join("Workbench", "deeper"))
  let opened = 0
  for (const { name, variable } of shells) {
    await test.step(name, async () => {
      await openTab(window, name, "Workbench")
      const shell = screen(window, `${name} terminal`)
      await expect(shell).toContainText(/[>$#]\s*$/)
      await expect(window.locator(".status [role=status]")).toHaveText(name)
      await window.keyboard.type("cd deeper\r")
      await window.keyboard.type("codex --model best \"two words & more\"\r")
      await expect(marked(window, "Codex in deeper")).toBeVisible()
      const codex = screen(window, "Codex terminal")
      await expect(codex).toContainText("account member@example.test")
      opened += 1
      await expect.poll(async () => (await computer.sessions("codex")).length).toBe(opened)
      const { folder, args } = (await computer.sessions("codex")).at(-1) ?? { folder: "", args: [] }
      expect(folder).toBe(join(computer.home, "Workbench", "deeper"))
      expect(args.slice(-3)).toEqual(["--model", "best", "two words & more"])
      expect(textOf(await computer.ask("codex", "mentat_list_work_items", { request: { projectId: PROJECT.id } }))).toContain("Solo developers")

      // Neither the agent nor what it starts knows the way to the tab.
      for (const gone of ["WORKBENCH_TAB", "WORKBENCH_TAB_KEY", "WORKBENCH_COMMANDS", "WORKBENCH_PROGRAM"]) {
        await window.keyboard.type(`env ${gone}\r`)
        await expect(codex).toContainText(`${gone}=unset`)
      }
      const { servers } = await computer.link("codex")
      await window.keyboard.type("exit 3\r")
      await expect(marked(window, `${name} in deeper`)).toBeVisible()
      // The member types on at the prompt, where no secret of the agent ever stood.
      await window.keyboard.type(`echo "[${variable}WORKBENCH_SESSION${variable === "%" ? "%" : ""}]"\r`)
      await expect(shell).toContainText(variable === "%" ? "\"[%WORKBENCH_SESSION%]\"" : "[]")
      for (const { secret } of servers) await expect(shell).not.toContainText(secret)
      // A command that starts no session runs like everywhere else.
      await window.keyboard.type("claude --version\r")
      await expect(shell).toContainText(`${CLAUDE_VERSION} (Claude Code)`)
      await window.screenshot({ path: shot(`tabs-shell-${name.replaceAll(" ", "-")}`) })
      await window.keyboard.type("exit\r")
      const ended = window.getByRole("heading", { name: `${name} ended` })
      await expect(async () => expect(await ended.count() + await window.getByRole("heading", { name: "Open a tab" }).count()).toBe(1)).toPass()
      if (await ended.count()) await window.getByRole("button", { name: "Close tab", exact: true }).click()
    })
  }
})

test("#10 a second agent in the same tab runs without Workbench and says so", async ({ computer, start }) => {
  test.skip(process.platform === "win32", "No shell of Windows puts an agent aside")
  await bothAgents(computer)
  const { window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await openTab(window, "bash", "Workbench")
  await expect(screen(window, "bash terminal")).toContainText(/[$#]\s*$/)
  await window.keyboard.type("codex &\r")
  await expect(marked(window, /^Codex/)).toBeVisible()
  await window.keyboard.type("claude\r")
  await expect(screen(window, "Codex terminal")).toContainText("Another agent already works in this tab.")
})

test("#10 an agent that isn't ready opens no tab, and says what it needs", async ({ computer, start }) => {
  await computer.install("codex", { version: CODEX_VERSION })
  const { window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await openTab(window, "Codex")
  const alert = window.getByRole("region", { name: "Console" }).getByRole("alert")
  await expect(alert).toHaveText("Codex is signed out.")
  await expect(tabs(window).locator(".session")).toHaveCount(0)
  await window.screenshot({ path: shot("tabs-refused") })
  await window.locator(".left .notices").getByRole("button", { name: "Agents and tools" }).click()
  await expect(window.getByRole("heading", { name: "Agents and tools" })).toBeVisible()
})
