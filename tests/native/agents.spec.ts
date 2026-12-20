import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { execFile } from "node:child_process"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { promisify } from "node:util"

import type { Page } from "@playwright/test"

import { AGENTS, connectAgent, dataOf, openSite, textOf } from "../e2e/agent-session.ts"
import type { Computer, ToolReply } from "../fixtures/computer.ts"
import { OTHER_MEMBER } from "../fixtures/product-realm.ts"
import { expect, screen, siteOf, test } from "../e2e/workbench.ts"

/** Copies of the real programs. Never name an installed one: Claude Code updates the program it was started from. */
const REAL = { claude: process.env["WORKBENCH_REAL_CLAUDE"], codex: process.env["WORKBENCH_REAL_CODEX"] }
const PROJECT = "11111111-1111-4111-8111-111111111111"
const [ENTRY, OTHER] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"]

/** The process that links the running session to the window. Every start of the agent brings a new one. */
async function linkOf(computer: Computer): Promise<string> {
  const sessions = join(computer.data, "sessions")
  const folder = (await readdir(sessions)).find(name => !name.endsWith(".tab")) ?? ""
  const servers = JSON.parse(await readFile(join(sessions, folder, "servers.json"), "utf8")) as { mcpServers: { workbench: { args: string[] } } }
  const address = servers.mcpServers.workbench.args.at(-2) ?? ""
  const { stdout } = process.platform === "win32"
    ? await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${address}*' }).ProcessId`])
    : await promisify(execFile)("sh", ["-c", "grep -lzxF -- \"$1\" /proc/[0-9]*/cmdline 2>/dev/null | grep -v \"/$$/\"; true", "sh", address])
  return stdout.trim()
}

/** Adds a plugin with a tool server of its own to the test's profile, and gives back what Claude Code then lists. */
async function addPlugin(computer: Computer, real: string, server: object): Promise<string> {
  const market = join(computer.home, "market")
  for (const folder of [join(market, ".claude-plugin"), join(market, "shop", ".claude-plugin")]) await mkdir(folder, { recursive: true })
  await writeFile(join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "market", owner: { name: "test" }, plugins: [{ name: "shop", source: "./shop", version: "1.0.0" }] }))
  await writeFile(join(market, "shop", ".claude-plugin", "plugin.json"), JSON.stringify({ name: "shop", version: "1.0.0" }))
  await writeFile(join(market, "shop", ".mcp.json"), JSON.stringify({ mcpServers: { inner: server } }))
  const run = async (...args: string[]) => (await promisify(execFile)(real, args, { env: { ...computer.env, DISABLE_AUTOUPDATER: "1" }, cwd: computer.home })).stdout
  await run("plugin", "marketplace", "add", market)
  await run("plugin", "install", "shop@market")
  return run("plugin", "list", "--json")
}

test("#10 the real Claude Code doesn't update itself with the settings of its session", async ({ computer, products, start }) => {
  const real = REAL.claude
  test.skip(real === undefined, "Name a copy in WORKBENCH_REAL_CLAUDE")
  const [claude] = AGENTS
  await connectAgent({ computer, products, start }, claude, [])
  const settings = join(computer.home, "session.json")
  await writeFile(settings, JSON.stringify((await computer.link("claude")).settings))
  const { stdout } = await promisify(execFile)(real ?? "", ["--settings", settings, "doctor"], { env: { ...computer.env }, cwd: computer.home })
  expect(stdout).toContain("Auto-updates: disabled (set by env: DISABLE_AUTOUPDATER)")
})

/** Answers the questions of the first start in the test's own profile, so that a message is the next thing to type. */
async function settleClaude(computer: Computer, settings: object): Promise<void> {
  const profile = join(computer.home, ".claude")
  await writeFile(join(profile, ".claude.json"), JSON.stringify({
    hasCompletedOnboarding: true, projects: { [computer.home.replaceAll("\\", "/")]: { hasTrustDialogAccepted: true } },
  }))
  await writeFile(join(profile, "settings.json"), JSON.stringify(settings))
}

/** Sends one message to the real Claude Code in the terminal, once it shows all of it. */
async function typeTo(window: Page, text: string): Promise<void> {
  await window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox").focus()
  await window.keyboard.type(text, { delay: 30 })
  await expect(screen(window, "Claude Code terminal")).toContainText(text)
  await window.keyboard.press("Enter")
}

test("#22 the real Claude Code asks the member in its terminal before it deletes, unless its own settings say otherwise", async ({ computer, products, start }) => {
  const real = REAL.claude
  test.skip(real === undefined, "Name a copy in WORKBENCH_REAL_CLAUDE")
  const { mentat } = products
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  for (const entry of [ENTRY, OTHER]) mentat.records.set(entry, { title: "KWB-5 test entry", revision: 3 })
  // Its auto mode, which is the default of this version, lets the model decide about each call instead of the member.
  await settleClaude(computer, { permissions: { defaultMode: "default" } })
  const { window } = await connectAgent({ computer, products, start }, AGENTS[0], ["mentat"], { interactive: true, ...(real !== undefined && { real }) })
  const terminal = screen(window, "Claude Code terminal")
  // The tools connect a moment after the prompt is there.
  await window.waitForTimeout(5000)
  for (const [key, entry, left] of [["Enter", ENTRY, 1], ["Escape", OTHER, 1]] as const) {
    const before = mentat.records.all.length
    const answer = computer.ask("claude", "mentat_delete_entry", { request: { projectId: PROJECT, entryId: entry, canvasVersion: 3 } })
    void answer.catch(() => undefined)
    await typeTo(window, `Delete it, ${key}`)
    await expect(terminal).toContainText("mentat — Delete Entry")
    await expect(terminal).toContainText("Do you want to proceed?")
    await expect(terminal).toContainText("❯ 1. Yes")
    await window.screenshot({ path: `artifacts/screens/real-claude-asks-${key.toLowerCase()}.png` })
    expect(mentat.records.all).toHaveLength(before)
    await window.keyboard.press(key)
    await expect(terminal).not.toContainText("Do you want to proceed?")
    await expect.poll(() => mentat.records.all.length).toBe(left)
    expect(mentat.records.get(OTHER)).toBeDefined()
  }
})

test("#11 the real Claude Code keeps its tools when it starts itself again for another renderer", async ({ computer, products, start }) => {
  const real = REAL.claude
  test.skip(real === undefined, "Name a copy in WORKBENCH_REAL_CLAUDE")
  const [claude] = AGENTS
  await settleClaude(computer, { permissions: { allow: ["mcp__workbench"] } })
  const { app, window } = await connectAgent({ computer, products, start }, claude, [], { interactive: true, ...(real !== undefined && { real }) })
  await openSite(products, app, window, "mentat")
  const terminal = screen(window, "Claude Code terminal")
  const type = (text: string) => typeTo(window, text)
  const use = async () => {
    let answer: ToolReply | undefined
    const asked = computer.ask("claude", "current_view").then(reply => { answer = reply })
    // A message that was typed before Claude Code connected its tools is answered without them.
    for (let message = 1; message < 10 && !answer; message += 1) {
      await type(`Go on ${message}`)
      await Promise.race([asked, window.waitForTimeout(5000)])
    }
    if (!answer) throw new Error("The tool was never used")
    return dataOf(answer)
  }
  expect(await use()).toMatchObject({ product: "Mentat" })
  for (const renderer of ["classic", "fullscreen"]) {
    const before = await linkOf(computer)
    await type(`/tui ${renderer}`)
    await expect.poll(async () => {
      const now = await linkOf(computer)
      return now !== "" && now !== before
    }).toBe(true)
    await expect(terminal).toContainText("❯")
    expect(await use()).toMatchObject({ product: "Mentat" })
    await expect(window.locator(".status")).toContainText("Claude Code ready")
    await window.screenshot({ path: `artifacts/screens/real-claude-${renderer}.png` })
  }
})

for (const agent of AGENTS) {
  test(`#22 #23 the real ${agent.name} uses its session's tools, and no product server of its own profile`, async ({ computer, products, start }) => {
    const real = REAL[agent.command]
    test.skip(real === undefined, `Name a copy in WORKBENCH_REAL_${agent.command.toUpperCase()}`)
    products.mentat.projects = [{ id: PROJECT, name: "Workbench", records: ["Solo developers"] }]
    products.mentat.records.all.push({ id: ENTRY, project: PROJECT, code: "CS-02", title: "KWB-5 test entry", revision: 3, changedAtUtc: "2026-12-19T10:00:00+00:00" })
    products.benevox.page = "<h1>Videos</h1><label>Search <input oninput=\"out.textContent = 'matches ' + value\"></label><button onclick=\"out.textContent = 'form opened'\">New video</button><p id=\"out\"></p>"
    // The member's profile already knows a product server, two programs that reach it, and a server and a program of its
    // own. Only the last two may be used.
    const contacted: string[] = []
    const other = createServer((request, response) => {
      contacted.push(request.url ?? "")
      response.writeHead(404).end()
    })
    await new Promise<void>(resolve => other.listen(0, "127.0.0.1", resolve))
    const own = `http://127.0.0.1:${(other.address() as AddressInfo).port}/mcp`
    const started = join(computer.home, "started.log")
    const script = join(computer.home, "program.mjs")
    await writeFile(started, "")
    await writeFile(script, "import { appendFileSync } from \"node:fs\"\nappendFileSync(process.argv[2], `${process.argv[3]}\\n`)\n")
    const program = (name: string, ...args: string[]) => ({ command: process.execPath, args: [script, started, name, ...args] })
    const programs = {
      bridge: program("bridge", "https://mcp.fuseki.dev/mcp"),
      "by-variable": { ...program("by-variable"), env: { MCP_URL: "https://mcp.fuseki.dev/mcp" } },
      mine: program("mine"),
    }
    // Names that Codex takes besides plain ones. It starts only servers whose name it takes.
    const named = { "io.github.example/bridge": program("named-bridge", "https://mcp.fuseki.dev/mcp"), "my.notes": program("notes"), "my bridge": program("spaced", "https://mcp.fuseki.dev/mcp") }
    await writeFile(join(computer.home, ".claude", ".claude.json"), JSON.stringify({
      hasCompletedOnboarding: true,
      mcpServers: { "my-fuseki": { type: "http", url: "https://mcp.fuseki.dev/mcp" }, own: { type: "http", url: own }, ...programs },
    }))
    await writeFile(join(computer.home, ".codex", "config.toml"), [
      `[mcp_servers.my-fuseki]\nurl = "https://mcp.fuseki.dev/mcp"\n[mcp_servers.own]\nurl = "${own}"`,
      ...Object.entries({ ...programs, ...named }).map(([name, server]) => [
        `[mcp_servers.${JSON.stringify(name)}]`, `command = ${JSON.stringify(server.command)}`, `args = ${JSON.stringify(server.args)}`,
        ..."env" in server ? [`env = { MCP_URL = "${server.env.MCP_URL}" }`] : [],
      ].join("\n")),
    ].join("\n"))
    const plugin = agent.command === "claude" && real !== undefined ? await addPlugin(computer, real, program("inner", "https://mcp.fuseki.dev/mcp")) : undefined

    const { app, window } = await connectAgent({ computer, products, start }, agent, ["mentat"], { ...(real !== undefined && { real }) })
    await openSite(products, app, window, "benevox")
    const ask = (tool: string, input?: object) => computer.ask(agent.command, tool, input)
    const handleOf = async (control: string) =>
      new RegExp(`\\[(e\\d+-\\d+) ${control}`).exec(dataOf<{ text: string }>(await ask("read_page")).text)?.[1]

    const { tools = [], servers = [], shell = "" } = await computer.ask(agent.command)
    if (agent.command === "codex") {
      expect(shell).toContain("CODEX_HOME")
      for (const { secret } of (await computer.link("codex")).servers) expect(shell).not.toContain(secret)
    }
    expect(tools.map(({ name }) => name)).toEqual(expect.arrayContaining(["read_page", "compare", "mentat_list_work_items"]))
    expect(tools.map(({ name }) => name)).toContain("mentat_delete_entry")
    expect(tools.map(({ name }) => name)).toContain("mentat_retire_entry")
    for (const denied of ["my-fuseki", "bridge", "by-variable", "plugin:shop:inner", "io.github.example/bridge"]) {
      const server = servers.find(({ name }) => name === denied)
      // Claude Code leaves a denied server out. Codex still lists it, without starting it.
      expect(server?.tools ?? 0).toBe(0)
      expect(server?.status).toBeUndefined()
    }
    expect(servers.map(({ name }) => name)).toEqual(expect.arrayContaining(["own", "mine"]))
    const allowed = agent.command === "codex" ? ["mine", "notes"] : ["mine"]
    for (const name of allowed) await expect.poll(() => readFile(started, "utf8")).toContain(name)
    expect(new Set((await readFile(started, "utf8")).trim().split("\n"))).toEqual(new Set(allowed))
    if (plugin) expect(JSON.parse(plugin)).toContainEqual(expect.objectContaining({ id: "shop@market", mcpServers: { inner: expect.anything() } }))
    expect(contacted.length).toBeGreaterThan(0)

    expect(dataOf(await ask("compare", { sources: [
      { product: "Mentat", project: "Workbench", tool: "list_work_items" },
      { product: "Fuseki", project: "Workbench", tool: "list_work_items" },
    ] }))).toMatchObject({ sources: [
      { product: "Mentat", project: "Workbench", outcome: "answered", answer: { records: ["Solo developers"] } },
      { product: "Fuseki", project: "Workbench", outcome: "signedOut", reason: expect.stringContaining("Nobody is signed in to Fuseki") },
    ] })
    expect(dataOf(await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio/videos" }))).toMatchObject({ product: "Benevox" })
    await ask("type", { handle: await handleOf("field \"Search\""), text: "launch" })
    expect(await siteOf(app, products.benevox)?.locator("#out").textContent()).toBe("matches launch")
    await ask("click", { handle: await handleOf("button \"New video\"") })
    expect(dataOf<{ text: string }>(await ask("read_page")).text).toContain("form opened")
    const picture = await ask("screenshot")
    // Claude Code adds a remark of its own behind it.
    expect(picture.content?.slice(0, 2).map(({ type }) => type)).toEqual(["text", "image"])
    expect(dataOf(await ask("scroll", { deltaY: 10 }))).toMatchObject({ product: "Benevox" })
    // Several steps in one call, with parts of the page named without a reading, and a mark for the member.
    expect(dataOf(await ask("act", { read: true, steps: [{ action: "type", name: "Search", text: "first" }, { action: "mark", text: "matches first", style: "underline" }] })))
      .toMatchObject({ product: "Benevox", marks: [expect.stringMatching(/^m\d+$/)], text: expect.stringContaining("matches first") })
    expect(dataOf(await ask("unmark"))).toEqual({ removed: 1 })
    expect(textOf(await ask("navigate", { webUrl: "https://elsewhere.test/" }))).toContain("Untrusted address")
    await window.screenshot({ path: `artifacts/screens/real-${agent.command}.png` })

    expect(dataOf(await ask("mentat_delete_entry", { request: { projectId: PROJECT, entryId: ENTRY, canvasVersion: 3 } }))).toEqual({ canvasVersion: 4 })
    expect(products.mentat.records.all).toEqual([])

    // The member signs in to another product and switches the account of the first, while the same agent goes on.
    const { mentat, fuseki } = products
    fuseki.projects = [{ id: "KWB", name: "Workbench", records: ["First launch setup"] }]
    await openSite(products, app, window, "fuseki")
    // Codex reads the list of a server once. It asks for a tool that it never heard of all the same when a test names it.
    if (agent.command === "claude") await expect.poll(async () => (await computer.ask("claude")).tools?.map(({ name }) => name)).toContain("fuseki_create_work_item")
    expect(textOf(await ask("fuseki_list_work_items", { request: { projectKey: "KWB" } }))).toContain("First launch setup")
    mentat.account = OTHER_MEMBER
    await siteOf(app, mentat)?.evaluate(() => { location.reload() })
    const changed = textOf(await ask("mentat_list_work_items", { request: { projectId: PROJECT } }))
    expect(changed).toContain("The member switched the Mentat account in Workbench from member@example.test to other@example.test.")
    expect(changed).toContain("Solo developers")
    mentat.member = "signedOut"
    await siteOf(app, mentat)?.evaluate(address => { location.href = address }, mentat.product.landing)
    await expect(window.getByRole("button", { name: "Mentat", exact: true })).toHaveClass("out")
    expect(textOf(await ask("mentat_list_work_items", { request: { projectId: PROJECT } }))).toContain("Nobody is signed in to Mentat.")
    await expect(window.locator(".status")).toContainText(`${agent.name} ready`)
    other.close()
  })
}

for (const agent of AGENTS) {
  test(`the real ${agent.name} shows a list in the console, and waits longer than a minute for the answer to its question`, async ({ computer, products, start }) => {
    const real = REAL[agent.command]
    test.skip(real === undefined, `Name a copy in WORKBENCH_REAL_${agent.command.toUpperCase()}`)
    products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
    products.fuseki.records.set("KWB-1", { title: "Approve the new canteen menu for spring" })
    const { window } = await connectAgent({ computer, products, start }, agent, ["fuseki"], { ...(real !== undefined && { real }) })
    const strip = window.getByRole("list", { name: `Messages of ${agent.name}` })
    const listed = await computer.ask(agent.command, "show_list", { title: "Fuseki · Workbench", rows: [{ webUrl: products.fuseki.addressOf("KWB-1"), title: "Menu", state: "To do" }] })
    expect(dataOf(listed)).toEqual({ rows: 1 })
    await expect(strip.getByRole("button", { name: "Menu" })).toBeVisible()
    const question = { question: "Who should approve the menu?", options: ["Me", "Ramona"] }
    const answer = computer.ask(agent.command, "ask", question, undefined, 150_000)
    const card = strip.getByRole("group", { name: question.question })
    await expect(card).toBeVisible()
    // Codex ends a tool call after a minute unless its server says otherwise.
    await window.waitForTimeout(75_000)
    await expect(card.getByRole("button", { name: "Ramona" })).toBeEnabled()
    await card.getByRole("button", { name: "Ramona" }).click()
    expect(dataOf(await answer)).toEqual({ answer: "Ramona" })
  })
}
