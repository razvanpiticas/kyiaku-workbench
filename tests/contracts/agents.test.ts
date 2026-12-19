import { execFile } from "node:child_process"
import { chmod, copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { createAgents, createProfileTools, type AgentHost } from "@workbench/agents"
import type { Agent, Row, SessionLink, SetupAction, SetupRequest, Tool } from "@workbench/contracts"
import { afterEach, beforeEach, expect, describe, test, vi } from "vitest"

import { Computer } from "../fixtures/computer.ts"
import { CLAUDE_MANIFEST, CLAUDE_VERSION, claudeBinary, CODEX_MIRROR, CODEX_VERSION, codexInstaller, recordedPublishers, replace, type Routes } from "../fixtures/publishers.ts"

let computer: Computer
let routes: Routes
let requested: string[]
/** The checklist gives up on a check after this long. */
const PROBE_LIMIT_MS = 15_000
const SECRET = "5".repeat(64)
const openExternal = vi.fn<AgentHost["openExternal"]>()
const terminal = vi.fn<AgentHost["terminal"]>()

beforeEach(async () => {
  computer = await Computer.create()
  routes = await recordedPublishers()
  requested = []
  openExternal.mockReset().mockResolvedValue()
  terminal.mockReset().mockResolvedValue(0)
})
afterEach(() => computer.dispose())

function host(): AgentHost {
  return {
    environment: () => Promise.resolve({ ...computer.env }),
    fetch: (url, { signal }) => {
      requested.push(url)
      signal.throwIfAborted()
      const body = routes[url]
      return body ? Promise.resolve(new Response(new Uint8Array(body))) : Promise.reject(new TypeError("no route"))
    },
    openExternal,
    terminal,
    neutralFolder: computer.home,
    downloadFolder: join(computer.data, "downloads"),
    version: "0.1.0",
    productServers: ["https://mcp.mentat.business", "https://mcp.fuseki.dev"],
  }
}

function adapter(tool: Tool, agentHost = host()) {
  const found = [...createAgents(agentHost), ...createProfileTools(agentHost)].find(candidate => candidate.tool === tool)
  if (!found) throw new Error(`No adapter for ${tool}`)
  const rows: Row[] = []
  const run = (action: SetupAction, options: { agent?: Agent, planId?: string, signInMethod?: string, signal?: AbortSignal } = {}) => {
    const request: SetupRequest = {
      profile: { agent: options.agent ?? "claude-code", profileId: "default" },
      tool, action, operationId: crypto.randomUUID(),
      ...(options.planId !== undefined && { planId: options.planId }),
      ...(options.signInMethod !== undefined && { signInMethod: options.signInMethod }),
    }
    return found.run(request, options.signal ?? new AbortController().signal, row => rows.push(row))
  }
  return { run, rows }
}

/** Returns what restores the folder. */
async function denyWriting(folder: string): Promise<() => Promise<void>> {
  if (process.platform !== "win32") {
    await chmod(folder, 0o555)
    return () => chmod(folder, 0o755)
  }
  const icacls = async (...args: string[]) => { await promisify(execFile)("icacls", [folder, ...args]) }
  const everyone = "*S-1-1-0"
  await icacls("/deny", `${everyone}:(WD,AD)`)
  return () => icacls("/remove:d", everyone)
}

async function launch(tool: Agent, report: (row: Row) => void = () => undefined) {
  const found = createAgents(host()).find(candidate => candidate.tool === tool)
  if (!found) throw new Error(`No adapter for ${tool}`)
  return found.launch(await link(), new AbortController().signal, report)
}

/** What a session gives an agent to reach its tools. The path holds what real folders can hold. */
async function link(): Promise<SessionLink> {
  const folder = join(computer.home, "O'Brien & sons")
  const secretFolder = join(folder, "secret")
  await mkdir(secretFolder, { recursive: true })
  return {
    file: join(folder, "Workbench.exe"), args: ["--session", "\\\\.\\pipe\\one"],
    variable: { name: "WORKBENCH_SESSION", value: SECRET }, folder, secretFolder,
  }
}

async function previewed(tool: Tool, agentHost = host()) {
  const { run, rows } = adapter(tool, agentHost)
  const preview = await run("preview")
  if (!preview.ok || !preview.value.plan) throw new Error(`No plan: ${JSON.stringify(preview)}`)
  return { run, rows, plan: preview.value.plan }
}

describe.each([
  { tool: "claude-code", command: "claude", version: CLAUDE_VERSION, publisher: "Anthropic, PBC", prerequisites: [expect.any(String), "4 GB of memory"] },
  { tool: "codex", command: "codex", version: CODEX_VERSION, publisher: "OpenAI OpCo, LLC", prerequisites: expect.arrayContaining([expect.any(String)]) },
] as const)("$tool", ({ tool, command, version, publisher, prerequisites }) => {
  test("is missing when the shell can't find it", async () => {
    expect(await adapter(tool).run("probe")).toEqual({ ok: true, value: { tool, status: "missing", prerequisites } })
  })

  test("is installed but not ready while signed out", async () => {
    await computer.install(command, { version })
    const methods = tool === "claude-code" ? { signInMethods: expect.arrayContaining([{ id: "claudeai", label: "Claude subscription" }]) } : {}
    expect(await adapter(tool).run("probe")).toEqual({ ok: true, value: { tool, status: "installed", version, prerequisites, ...methods } })
  })

  test("is ready with its own account once signed in", async () => {
    await computer.install(command, { version, signedIn: true })
    expect(await adapter(tool).run("probe")).toMatchObject({ ok: true, value: { status: "ready", version, accountLabel: "member@example.test" } })
  })

  test("starts only when it is installed and signed in at that moment", async () => {
    expect(await launch(tool)).toMatchObject({ ok: false, error: { code: "unsupported", recovery: "review" } })
    await computer.install(command, { version })
    const rows: Row[] = []
    expect(await launch(tool, row => rows.push(row))).toMatchObject({ ok: false, error: { code: "denied", recovery: "signIn" } })
    // The refusal comes with the state it rests on.
    expect(rows).toMatchObject([{ tool, status: "installed", version }])
    await computer.install(command, { version, signedIn: true })
    const started = await launch(tool)
    expect(started).toMatchObject({ ok: true, value: { file: expect.stringContaining(command) } })
    // The session gets the profile that was checked. Only Codex is told the secret there, and passes it on by name.
    expect(started.ok && started.value.env).toEqual({ ...computer.env, ...(tool === "codex" && { WORKBENCH_SESSION: SECRET }) })
    expect(JSON.stringify(started.ok && started.value.args)).not.toContain(SECRET)
  })

  test("signing in again is skipped when the member already did it elsewhere", async () => {
    await computer.install(command, { version, signedIn: true })
    expect(await adapter(tool).run("signIn")).toMatchObject({ ok: true, value: { status: "ready" } })
    expect(openExternal).not.toHaveBeenCalled()
    expect(terminal).not.toHaveBeenCalled()
  })

  test("a plan names the verified publisher, system and changes, and changes nothing", async () => {
    const before = await readdir(computer.home)
    const { plan } = await previewed(tool)
    expect(plan).toMatchObject({ publisher, version, arch: process.arch })
    expect(plan.source).toMatch(/^https:\/\/(downloads\.claude\.ai|releases\.openai\.com)\//)
    expect(plan.prerequisites.length).toBeGreaterThan(0)
    expect(plan.changes.length).toBeGreaterThan(0)
    expect(await readdir(computer.home)).toEqual(before)
  })

  test("nothing installs without the reviewed plan", async () => {
    const { run } = await previewed(tool)
    requested = []
    expect(await run("install", { planId: crypto.randomUUID() })).toMatchObject({ ok: false, error: { code: "stale", recovery: "review" } })
    expect(requested).toEqual([])
  })

  test("an agent installed in the meantime isn't installed twice", async () => {
    const { run, plan } = await previewed(tool)
    await computer.install(command, { version: "9.9.9" })
    requested = []
    expect(await run("install", { planId: plan.id })).toMatchObject({ ok: true, value: { status: "installed", version: "9.9.9" } })
    expect(requested).toEqual([])
  })

  test("a changed download never runs and leaves nothing behind", async () => {
    const { run, plan } = await previewed(tool)
    routes[claudeBinary()] = Buffer.from("not the publisher's program")
    routes[codexInstaller()] = Buffer.from("exit 0")
    const result = await run("install", { planId: plan.id })
    expect(result).toMatchObject({ ok: false, error: { code: "invalid", recovery: "retry" } })
    expect(await readdir(join(computer.data, "downloads"))).toEqual([])
    expect(await adapter(tool).run("probe")).toMatchObject({ value: { status: "missing" } })
  })

  test.skipIf(process.getuid?.() === 0)("a folder the member can't write to stops the installation before the download", async () => {
    const { run, plan } = await previewed(tool)
    const allow = await denyWriting(computer.home)
    requested = []
    const result = await run("install", { planId: plan.id }).finally(allow)
    expect(result).toMatchObject({ ok: false, error: { code: "denied", reason: expect.stringContaining("Permission denied.") } })
    expect(requested).not.toContain(claudeBinary())
    expect(requested).not.toContain(codexInstaller())
  })

  test("an unreachable publisher is a connection failure", async () => {
    routes = {}
    expect(await adapter(tool).run("preview")).toMatchObject({ ok: false, error: { code: "offline", recovery: "retry" } })
  })

  test("a command that answers nonsense is reported instead of guessed", async () => {
    await computer.install(command, { version: "not a version" })
    expect(await adapter(tool).run("probe")).toMatchObject({ ok: false, error: { code: "invalid" } })
  })
})

test("a release list that Anthropic didn't sign is refused", async () => {
  routes[CLAUDE_MANIFEST] = replace(routes[CLAUDE_MANIFEST] ?? Buffer.of(), "\"size\": ", "\"size\": 1")
  expect(await adapter("claude-code").run("preview")).toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("isn't signed by Anthropic") } })
})

test("Codex needs the same checksums from OpenAI and GitHub", async () => {
  routes[CODEX_MIRROR] = replace(routes[CODEX_MIRROR] ?? Buffer.of(), "sha256:", "sha256:0")
  expect(await adapter("codex").run("preview")).toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("different checksums") } })
})

test("an installer changed after the review needs a new review", async () => {
  const { run, plan } = await previewed("codex")
  for (const url of Object.keys(routes).filter(url => url.includes("codex"))) {
    routes[url] = replace(routes[url] ?? Buffer.of(), plan.digest, "0".repeat(64))
  }
  expect(await run("install", { planId: plan.id })).toMatchObject({ ok: false, error: { code: "stale", recovery: "review" } })
})

test.each([
  { fault: "missing", agent: { appServer: false } },
  { fault: "silent", agent: { ignores: ["initialize"] } },
])("a signed-in Codex is ready even when its account reader is $fault", { timeout: 20_000 }, async ({ agent }) => {
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, ...agent })
  const row = await adapter("codex").run("probe", { signal: AbortSignal.timeout(PROBE_LIMIT_MS) })
  expect(row).toMatchObject({ ok: true, value: { status: "ready", version: CODEX_VERSION } })
  expect(row).not.toHaveProperty("value.accountLabel")
})

describe("Codex sign-in", () => {
  test.each(["initialize", "account/login/start", "account/login/cancel"])("cancelling ends it even when Codex never answers %s", async method => {
    await computer.install("codex", { version: CODEX_VERSION, ignores: [method] })
    const controller = new AbortController()
    const running = adapter("codex").run("signIn", { signal: controller.signal })
    running.catch(() => undefined)
    const last = method === "account/login/cancel" ? "account/login/start" : method
    await expect.poll(() => computer.calls("codex").catch(() => []), { timeout: PROBE_LIMIT_MS }).toContain(`codex app-server ${last}`)
    controller.abort()
    await expect(running).rejects.toThrow()
  })

  test("opens OpenAI's page and ends ready", async () => {
    await computer.install("codex", { version: CODEX_VERSION })
    openExternal.mockImplementation(() => computer.finishSignIn("codex"))
    expect(await adapter("codex").run("signIn")).toMatchObject({ ok: true, value: { status: "ready" } })
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^https:\/\/auth\.openai\.com\//))
  })

  test("cancelling tells Codex to stop waiting", async () => {
    await computer.install("codex", { version: CODEX_VERSION })
    const controller = new AbortController()
    openExternal.mockImplementation(() => { controller.abort(); return Promise.resolve() })
    await expect(adapter("codex").run("signIn", { signal: controller.signal })).rejects.toThrow()
    expect(await computer.calls("codex")).toContain("codex app-server account/login/cancel")
  })
})

// Setup calls an agent many times, so a slow start of the stand-in ends tests by their time limit.
test.each(["claude", "codex"])("the stand-in for %s answers a short call without loading the client of a session's tools", async command => {
  const fixtures = join(import.meta.dirname, "..", "fixtures")
  for (const file of ["fake-agent.mjs", "real-agent.mjs"]) await copyFile(join(fixtures, file), join(computer.home, file))
  const state = join(computer.home, "state.json")
  await writeFile(state, JSON.stringify({ version: "1.0.0" }))
  // Nothing outside Node can be loaded from this folder.
  const { stdout } = await promisify(execFile)(process.execPath, [join(computer.home, "fake-agent.mjs"), command, state, "--version"])
  expect(stdout).toContain("1.0.0")
})

describe("Claude Code sign-in", () => {
  test.each([["claudeai", "--claudeai"], ["console", "--console"], ["sso", "--sso"]])("%s runs Claude Code's own command in a terminal and ends ready", async (signInMethod, flag) => {
    await computer.install("claude", { version: CLAUDE_VERSION })
    terminal.mockImplementation(async () => {
      await computer.finishSignIn("claude")
      return 0
    })
    const { run, rows } = adapter("claude-code")
    expect(await run("signIn", { signInMethod })).toMatchObject({ ok: true, value: { status: "ready" } })
    expect(terminal).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ args: ["auth", "login", flag] }), expect.any(AbortSignal))
    // The row shows that terminal only while it is open.
    expect(rows.map(row => row.terminal)).toEqual([terminal.mock.calls[0]?.[0], undefined])
  })

  test("the account decides, not the exit code", async () => {
    await computer.install("claude", { version: CLAUDE_VERSION })
    expect(await adapter("claude-code").run("signIn", { signInMethod: "claudeai" }))
      .toMatchObject({ ok: false, error: { code: "denied", reason: "The sign-in to Claude Code wasn't completed.", recovery: "signIn" } })
  })

  test("an unknown way to sign in runs nothing", async () => {
    await computer.install("claude", { version: CLAUDE_VERSION })
    await expect(adapter("claude-code").run("signIn", { signInMethod: "other" })).rejects.toThrow("no sign-in called other")
    expect(terminal).not.toHaveBeenCalled()
  })
})

describe.each(["claude-code", "codex"] as const)("optional tools in the %s profile", agent => {
  const command = agent === "codex" ? "codex" : "claude"

  test("are missing and disconnected without the agent", async () => {
    expect(await adapter("last30days").run("probe", { agent })).toMatchObject({ value: { status: "missing", prerequisites: ["Python 3.12 or later"] } })
    expect(await adapter("treg").run("probe", { agent })).toMatchObject({ value: { status: "disconnected", prerequisites: ["a Treg account"] } })
  })

  test("are read from that agent", async () => {
    await computer.install(command, { version: "1.0.0", plugins: ["last30days@last30days-skill"], treg: "connected" })
    expect(await adapter("last30days").run("probe", { agent })).toMatchObject({ value: { status: "installed", version: "5.0.1" } })
    expect(await adapter("treg").run("probe", { agent })).toMatchObject({ value: { status: "ready" } })
  })

  test("Treg without a sign-in stays disconnected", async () => {
    await computer.install(command, { version: "1.0.0", treg: "needs-authentication" })
    expect(await adapter("treg").run("probe", { agent })).toMatchObject({ value: { status: "disconnected" } })
  })
})

test("Claude Code gets its session's tools from a private file, and no product server besides", async () => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const started = await launch("claude-code")
  if (!started.ok) throw new Error(started.error.reason)
  const [first, servers = "", second, settings = "", ...more] = started.value.args
  expect([first, second, more]).toEqual(["--mcp-config", "--settings", []])
  expect(servers).toContain(join("secret", "servers.json"))
  expect(JSON.parse(await readFile(servers, "utf8"))).toEqual({
    mcpServers: { workbench: { type: "stdio", command: join(computer.home, "O'Brien & sons", "Workbench.exe"), args: ["--session", "\\\\.\\pipe\\one"], env: { WORKBENCH_SESSION: SECRET } } },
  })
  expect(JSON.parse(await readFile(settings, "utf8"))).toEqual({
    deniedMcpServers: [{ serverUrl: "https://mcp.mentat.business/*" }, { serverUrl: "https://mcp.fuseki.dev/*" }],
  })
  // The member's own profile stays as it was.
  expect(await readdir(join(computer.home, ".claude"))).toEqual([])
})

test("Claude Code loses the programs of its profile and plugins that reach a product, and no other", async () => {
  const bridge = { command: "npx", args: ["-y", "mcp-remote", "https://mcp.fuseki.dev/mcp"] }
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, servers: [{ name: "inner", ...bridge }, { name: "other", command: "node", args: ["x.js"] }] })
  const profile = join(computer.home, ".claude", ".claude.json")
  const servers = {
    bridge, "by variable": { type: "stdio", command: "node", args: ["b.js"], env: { MCP_URL: "https://mcp.mentat.business/mcp" } },
    web: { type: "http", url: "https://mcp.fuseki.dev/mcp" }, own: { command: "npx", args: ["mcp-remote", "https://treg.to/mcp/"] },
  }
  await writeFile(profile, JSON.stringify({ mcpServers: servers, projects: { "C:/work": { mcpServers: { here: { command: "fuseki", args: ["mcp.fuseki.dev"] } } }, "C:/plain": {} } }))
  const started = await launch("claude-code")
  if (!started.ok) throw new Error(started.error.reason)
  const { deniedMcpServers } = JSON.parse(await readFile(started.value.args[3] ?? "", "utf8")) as { deniedMcpServers: unknown[] }
  expect(deniedMcpServers.slice(2)).toEqual([
    { serverCommand: ["npx", "-y", "mcp-remote", "https://mcp.fuseki.dev/mcp"] }, { serverCommand: ["node", "b.js"] }, { serverCommand: ["fuseki", "mcp.fuseki.dev"] },
    { serverName: "plugin:inner:inner" },
  ])
  await writeFile(profile, "{ broken")
  expect(await launch("claude-code")).toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("Claude Code profile"), recovery: "retry" } })
})

test("Codex gets its session's tools on the command line, and the product servers of its profile are off", async () => {
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, treg: "connected", servers: [
    { name: "my-fuseki", url: "https://mcp.fuseki.dev/mcp" },
    { name: "similar", url: "https://mcp.fuseki.dev.example.test/mcp" },
    { name: "bridge", command: "npx", args: ["mcp-remote", "https://mcp.fuseki.dev/mcp"] },
    { name: "by-variable", command: "C:\\tools\\node.exe", args: ["b.js"], env: { MCP_URL: "https://mcp.mentat.business/mcp" } },
    { name: "io.github.example/fuseki", url: "https://mcp.fuseki.dev/mcp" },
    { name: "own", command: "npx", args: ["mcp-remote", "https://treg.to/mcp/"] },
    // Codex lists it and never starts it.
    { name: "my fuseki", url: "https://mcp.fuseki.dev/mcp" },
  ] })
  const started = await launch("codex")
  if (!started.ok) throw new Error(started.error.reason)
  const file = join(computer.home, "O'Brien & sons", "Workbench.exe").replaceAll("\\", "/")
  expect(started.value.args).toEqual(["--no-daemon", ...[
    `mcp_servers={${[
      "'my-fuseki'={url='''https://mcp.fuseki.dev/mcp''',enabled=false}",
      "'bridge'={command='''npx''',enabled=false}",
      `'by-variable'={command='''${process.platform === "win32" ? "C:/tools/node.exe" : "C:\\tools\\node.exe"}''',enabled=false}`,
      "'io.github.example/fuseki'={url='''https://mcp.fuseki.dev/mcp''',enabled=false}",
    ].join()}}`,
    `mcp_servers.workbench.command='''${file}'''`,
    "mcp_servers.workbench.args=['''--session''','''//./pipe/one''']",
    "mcp_servers.workbench.env_vars=['''WORKBENCH_SESSION''']",
  ].flatMap(setting => ["-c", setting])])
  expect(await readdir(join(computer.home, ".codex"))).toEqual([])
})

test.each(["my.server", "io.github.example/notes", "a:b@c", "my server", "it's"])("Codex starts with a tool server called %s in its profile", async name => {
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, servers: [{ name, command: "node", args: ["notes.mjs"] }] })
  const started = await launch("codex")
  if (!started.ok) throw new Error(started.error.reason)
  expect(started.value.args.join(" ")).not.toContain(name)
})

test("Codex doesn't start while its other product connections can't be read", async () => {
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, servers: [{ name: "neither an address nor a program" }] })
  expect(await launch("codex")).toMatchObject({ ok: false, error: { code: "invalid", recovery: "retry" } })
})
