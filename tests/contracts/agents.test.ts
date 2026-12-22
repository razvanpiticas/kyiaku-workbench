import { execFile } from "node:child_process"
import { chmod, copyFile, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { promisify } from "node:util"

import type { Agent, Row, SessionLink, Tool } from "@workbench/contracts"
import { afterEach, beforeEach, expect, describe, test } from "vitest"

import type { Computer } from "../fixtures/computer.ts"
import { CLAUDE_MANIFEST, CLAUDE_VERSION, claudeBinary, CODEX_MIRROR, CODEX_VERSION, codexInstaller, codexPackage, listPackage, recordedCodexScript, replace } from "../fixtures/publishers.ts"
import { Adapters } from "./adapters.ts"

let adapters: Adapters
let computer: Computer
/** The checklist gives up on a check after this long. */
const PROBE_LIMIT_MS = 15_000
const SECRET = "5".repeat(64)

beforeEach(async () => {
  adapters = await Adapters.create()
  computer = adapters.computer
})
afterEach(() => computer.dispose())

const adapter = (tool: Tool) => adapters.adapter(tool)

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

/** True when this account still writes into the folder after denyWriting. */
async function writesAnyway(folder: string): Promise<boolean> {
  const probe = join(folder, "write-probe")
  try {
    await writeFile(probe, "", { flag: "wx" })
  } catch {
    return false
  }
  await rm(probe)
  return true
}

const signal = () => new AbortController().signal

function agent(tool: Agent) {
  const found = adapters.tools.agents.find(candidate => candidate.tool === tool)
  if (!found) throw new Error(`No adapter for ${tool}`)
  return found
}

/** What starts an agent that somebody typed in a tab. */
async function launch(tool: Agent, args: readonly string[] = [], folder = computer.home) {
  const joined = await agent(tool).join({ args, env: computer.env, folder }, async () => ({ ok: true, value: await link() }), signal())
  if (!joined) return { ok: false, error: "missing" } as const
  const { file, connection, problem } = joined
  return problem === undefined ? { ok: true, value: { file, args: connection?.args ?? [], env: connection?.env, typed: connection?.typed, connected: connection !== undefined } } as const : { ok: false, error: problem } as const
}

/** Where a session listens for one tool server, as each system names it. */
const addressOf = (server: string) => process.platform === "win32" ? `\\\\.\\pipe\\${server}` : `/tmp/one/${server}.sock`
const DOORS = [["workbench", "WORKBENCH_SESSION"], ["mentat", "WORKBENCH_SESSION_MENTAT"], ["fuseki", "WORKBENCH_SESSION_FUSEKI"]] as const
/** The secrets as Codex gets them. */
const SECRETS = Object.fromEntries(DOORS.map(([server, variable]) => [variable, `${SECRET} for ${server}`]))

/** What a session gives an agent to reach its tools. The path holds what real folders can hold. */
async function link(): Promise<SessionLink> {
  const folder = join(computer.home, "O'Brien & sons")
  await mkdir(folder, { recursive: true })
  return {
    file: join(folder, "Workbench.exe"), folder,
    doors: DOORS.map(([server, name]) => ({
      server, args: ["--session", addressOf(server), name], variable: { name, value: SECRETS[name] ?? "" },
      secretFile: () => Promise.resolve(`/private/${server}.secret`),
    })),
  }
}

async function previewed(tool: Tool) {
  const { run, rows } = adapter(tool)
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
    const rows: Row[] = []
    const ready = () => agent(tool).ready(signal(), row => rows.push(row))
    expect(await ready()).toMatchObject({ ok: false, error: { code: "unsupported", recovery: "review" } })
    expect(await launch(tool)).toEqual({ ok: false, error: "missing" })
    await computer.install(command, { version })
    rows.length = 0
    expect(await ready()).toMatchObject({ ok: false, error: { code: "denied", recovery: "signIn" } })
    // The refusal comes with the state it rests on.
    expect(rows).toMatchObject([{ tool, status: "installed", version }])
    await computer.install(command, { version, signedIn: true })
    expect(await ready()).toEqual({ ok: true, value: undefined })
    const started = await launch(tool)
    expect(started).toMatchObject({ ok: true, value: { file: expect.stringContaining(command), connected: true } })
    // Only Codex is told the secret in its variables, and passes it on by name.
    expect(started.ok && started.value.env).toEqual(tool === "codex" ? SECRETS : undefined)
    expect(JSON.stringify(started.ok && started.value.args)).not.toContain(SECRET)
  })

  test("only a command that starts a session is connected, whatever else was typed runs as it is", async () => {
    await computer.install(command, { version, signedIn: true })
    const isConnected = async (...args: string[]) => {
      const started = await launch(tool, args)
      for (const file of ["servers.json", "settings.json"]) await rm(join(computer.home, "O'Brien & sons", file), { force: true })
      return started.ok && started.value.connected
    }
    for (const args of [[], ["fix the tests"], ["--model", "best"], ...tool === "codex" ? [["resume", "--last"], ["exec", "say hi"]] : [["--continue"], ["-p", "say hi"]]]) {
      expect(await isConnected(...args), args.join(" ")).toBe(true)
    }
    for (const args of [["--version"], ["--help"], ["mcp", "list"], ["update"], ["doctor"], ["plugin", "list"]]) expect(await isConnected(...args), args.join(" ")).toBe(false)
  })

  test("a test asks the agent for its account and changes nothing", async () => {
    await computer.install(command, { version, signedIn: true })
    const before = await readdir(computer.home)
    expect(await adapter(tool).run("test")).toMatchObject({ ok: true, value: { status: "ready", version } })
    expect(await readdir(computer.home)).toEqual(before)
    await computer.install(command, { version })
    expect(await adapter(tool).run("test")).toMatchObject({ ok: false, error: { code: "denied", recovery: "signIn" } })
  })

  test("signing in again is skipped when the member already did it elsewhere", async () => {
    await computer.install(command, { version, signedIn: true })
    expect(await adapter(tool).run("signIn")).toMatchObject({ ok: true, value: { status: "ready" } })
    expect(adapters.openExternal).not.toHaveBeenCalled()
    expect(adapters.terminal).not.toHaveBeenCalled()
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
    adapters.requested = []
    expect(await run("install", { planId: crypto.randomUUID() })).toMatchObject({ ok: false, error: { code: "stale", recovery: "review" } })
    expect(adapters.requested).toEqual([])
  })

  test("an agent installed in the meantime isn't installed twice", async () => {
    const { run, plan } = await previewed(tool)
    await computer.install(command, { version: "9.9.9" })
    adapters.requested = []
    expect(await run("install", { planId: plan.id })).toMatchObject({ ok: true, value: { status: "installed", version: "9.9.9" } })
    expect(adapters.requested).toEqual([])
  })

  test("a changed download never runs and leaves nothing behind", async () => {
    const { run, plan } = await previewed(tool)
    adapters.routes[claudeBinary()] = Buffer.from("not the publisher's program")
    adapters.routes[codexInstaller()] = Buffer.from("exit 0")
    const result = await run("install", { planId: plan.id })
    expect(result).toMatchObject({ ok: false, error: { code: "invalid", recovery: "retry" } })
    expect(await readdir(join(computer.data, "downloads"))).toEqual([])
    expect(await adapter(tool).run("probe")).toMatchObject({ value: { status: "missing" } })
  })

  test("a folder the member can't write to stops the installation before the download", async ({ skip }) => {
    const { run, plan } = await previewed(tool)
    const allow = await denyWriting(computer.home)
    // Root, and on Windows an elevated administrator such as GitHub's runner, write past the folder's access list.
    if (await writesAnyway(computer.home)) {
      await allow()
      skip("This account writes past a folder's access list")
    }
    adapters.requested = []
    const result = await run("install", { planId: plan.id }).finally(allow)
    expect(result).toMatchObject({ ok: false, error: { code: "denied", reason: expect.stringContaining("Permission denied.") } })
    expect(adapters.requested).not.toContain(claudeBinary())
    expect(adapters.requested).not.toContain(codexInstaller())
  })

  test("an unreachable publisher is a connection failure", async () => {
    adapters.routes = {}
    expect(await adapter(tool).run("preview")).toMatchObject({ ok: false, error: { code: "offline", recovery: "retry" } })
  })

  test("a command that answers nonsense is reported instead of guessed", async () => {
    await computer.install(command, { version: "not a version" })
    expect(await adapter(tool).run("probe")).toMatchObject({ ok: false, error: { code: "invalid" } })
  })
})

test("a release list that Anthropic didn't sign is refused", async () => {
  adapters.routes[CLAUDE_MANIFEST] = replace(adapters.routes[CLAUDE_MANIFEST] ?? Buffer.of(), "\"size\": ", "\"size\": 1")
  expect(await adapter("claude-code").run("preview")).toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("isn't signed by Anthropic") } })
})

/** OpenAI's real installer with a small package. Its Windows form changes the registry, so it never runs here. */
describe.skipIf(process.platform === "win32")("installing Codex", () => {
  /** A package whose programs write down that they ran. */
  async function pack(name: string): Promise<{ folder: string, bytes: Buffer }> {
    const folder = join(computer.home, name)
    for (const file of ["bin/codex", "bin/codex-code-mode-host", "codex-path/rg", "codex-resources/bwrap"]) {
      await mkdir(dirname(join(folder, file)), { recursive: true })
      await writeFile(join(folder, file), `#!/bin/sh\necho ${name} >> "${ran()}"\n[ "$1" = --version ] && echo "codex-cli ${CODEX_VERSION}"\n`, { mode: 0o755 })
    }
    await writeFile(join(folder, "codex-package.json"), "{}")
    await symlink("bin/codex", join(folder, "codex"))
    const archive = `${folder}.tar.gz`
    await promisify(execFile)("tar", ["-czf", archive, "-C", folder, "."])
    return { folder, bytes: await readFile(archive) }
  }
  const ran = () => join(computer.home, "ran.log")
  const standalone = () => join(computer.home, ".codex", "packages", "standalone")

  beforeEach(async () => {
    adapters.routes[codexInstaller()] = await recordedCodexScript()
  })

  test("only the reviewed package is installed and started, whatever an earlier installation left", async () => {
    const reviewed = await pack("reviewed")
    listPackage(adapters.routes, reviewed.bytes)
    adapters.routes[codexPackage()] = reviewed.bytes
    const { run, plan } = await previewed("codex")
    const left = await pack("left")
    const release = join(standalone(), "releases", basename(codexPackage(), ".tar.gz").replace("codex-package", CODEX_VERSION))
    await mkdir(dirname(release), { recursive: true })
    await rename(left.folder, release)
    await symlink(release, join(standalone(), "current"))

    expect(await run("install", { planId: plan.id })).toMatchObject({ ok: true, value: { status: "installed", version: CODEX_VERSION } })
    expect(await readFile(join(computer.home, ".local", "bin", "codex"))).toEqual(await readFile(join(reviewed.folder, "bin", "codex")))
    expect(new Set((await readFile(ran(), "utf8")).trim().split("\n"))).toEqual(new Set(["reviewed"]))
    expect(await readdir(join(computer.data, "downloads"))).toEqual([])
  })

  test("another package than the reviewed one never runs, although the release host vouches for it", async () => {
    const [reviewed, other] = [await pack("reviewed"), await pack("other")]
    listPackage(adapters.routes, reviewed.bytes)
    adapters.routes[codexPackage()] = other.bytes
    const { run, plan } = await previewed("codex")
    expect(await run("install", { planId: plan.id })).toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("checksum") } })
    await expect(readFile(ran())).rejects.toThrow("ENOENT")
    await expect(readdir(standalone())).rejects.toThrow("ENOENT")
    expect(await adapter("codex").run("probe")).toMatchObject({ value: { status: "missing" } })
  })

  test("a computer without tar is told so before any download", async () => {
    const { run, plan } = await previewed("codex")
    Object.assign(computer.env, { PATH: computer.temp })
    adapters.requested = []
    expect(await run("install", { planId: plan.id })).toMatchObject({ ok: false, error: { code: "unsupported", reason: "Install tar first.", recovery: "retry" } })
    expect(adapters.requested).not.toContain(codexInstaller())
  })
})

test("Codex needs the same checksums from OpenAI and GitHub", async () => {
  adapters.routes[CODEX_MIRROR] = replace(adapters.routes[CODEX_MIRROR] ?? Buffer.of(), "sha256:", "sha256:0")
  expect(await adapter("codex").run("preview")).toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("different checksums") } })
})

test("an installer changed after the review needs a new review", async () => {
  const { run, plan } = await previewed("codex")
  for (const url of Object.keys(adapters.routes).filter(url => url.includes("codex"))) {
    adapters.routes[url] = replace(adapters.routes[url] ?? Buffer.of(), plan.digest, "0".repeat(64))
  }
  expect(await run("install", { planId: plan.id })).toMatchObject({ ok: false, error: { code: "stale", recovery: "review" } })
})

test.each([
  { fault: "missing", agent: { appServer: false } },
  { fault: "silent", agent: { ignores: ["initialize"] } },
])("a signed-in Codex is ready even when its account reader is $fault", async ({ agent }) => {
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
    adapters.openExternal.mockImplementation(() => computer.finishSignIn("codex"))
    expect(await adapter("codex").run("signIn")).toMatchObject({ ok: true, value: { status: "ready" } })
    expect(adapters.openExternal).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^https:\/\/auth\.openai\.com\//))
  })

  test("cancelling tells Codex to stop waiting", async () => {
    await computer.install("codex", { version: CODEX_VERSION })
    const controller = new AbortController()
    adapters.openExternal.mockImplementation(() => { controller.abort(); return Promise.resolve() })
    await expect(adapter("codex").run("signIn", { signal: controller.signal })).rejects.toThrow()
    expect(await computer.calls("codex")).toContain("codex app-server account/login/cancel")
  })
})

// Setup calls an agent many times, so a slow start of the stand-in ends tests by their time limit.
test.each(["claude", "codex"])("the stand-in for %s answers a short call without loading the client of a session's tools", async command => {
  const fixtures = join(import.meta.dirname, "..", "fixtures")
  for (const file of ["fake-agent.mjs", "fake-tools.mjs", "real-agent.mjs"]) await copyFile(join(fixtures, file), join(computer.home, file))
  const state = join(computer.home, "state.json")
  await writeFile(state, JSON.stringify({ version: "1.0.0" }))
  // Nothing outside Node can be loaded from this folder.
  const { stdout } = await promisify(execFile)(process.execPath, [join(computer.home, "fake-agent.mjs"), command, state, "--version"], { env: { ...computer.env } })
  expect(stdout).toContain("1.0.0")
})

describe("Claude Code sign-in", () => {
  test.each([["claudeai", "--claudeai"], ["console", "--console"], ["sso", "--sso"]])("%s runs Claude Code's own command in a terminal and ends ready", async (signInMethod, flag) => {
    await computer.install("claude", { version: CLAUDE_VERSION })
    adapters.terminal.mockImplementation(async () => {
      await computer.finishSignIn("claude")
      return 0
    })
    const { run, rows } = adapter("claude-code")
    expect(await run("signIn", { signInMethod })).toMatchObject({ ok: true, value: { status: "ready" } })
    expect(adapters.terminal).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ args: ["auth", "login", flag] }), expect.any(AbortSignal))
    // The row shows that terminal only while it is open.
    expect(rows.map(row => row.terminal)).toEqual([adapters.terminal.mock.calls[0]?.[0], undefined])
  })

  test("the account decides, not the exit code", async () => {
    await computer.install("claude", { version: CLAUDE_VERSION })
    expect(await adapter("claude-code").run("signIn", { signInMethod: "claudeai" }))
      .toMatchObject({ ok: false, error: { code: "denied", reason: "The sign-in to Claude Code wasn't completed.", recovery: "signIn" } })
  })

  test("an unknown way to sign in runs nothing", async () => {
    await computer.install("claude", { version: CLAUDE_VERSION })
    await expect(adapter("claude-code").run("signIn", { signInMethod: "other" })).rejects.toThrow("no sign-in called other")
    expect(adapters.terminal).not.toHaveBeenCalled()
  })
})

test("Claude Code gets its session's tools from a file without the secret, and no product server besides", async () => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const started = await launch("claude-code")
  if (!started.ok) throw new Error(started.error)
  const [first, servers = "", second, settings = "", ...more] = started.value.args
  expect([first, second, more]).toEqual(["--mcp-config", "--settings", []])
  const text = await readFile(servers, "utf8")
  // This file stays, because Claude Code reads it again when it starts itself again.
  expect(text).not.toContain(SECRET)
  expect(JSON.parse(text)).toEqual({ mcpServers: Object.fromEntries(DOORS.map(([server, variable]) => [server, {
    type: "stdio", command: join(computer.home, "O'Brien & sons", "Workbench.exe"), args: ["--session", addressOf(server), variable],
    env: { WORKBENCH_SESSION_FILE: `/private/${server}.secret` },
  }])) })
  expect(JSON.parse(await readFile(settings, "utf8"))).toEqual({
    deniedMcpServers: [{ serverUrl: "https://mcp.mentat.business/*" }, { serverUrl: "https://mcp.fuseki.dev/*" }],
    env: { DISABLE_AUTOUPDATER: "1" },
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
  if (!started.ok) throw new Error(started.error)
  const { deniedMcpServers } = JSON.parse(await readFile(started.value.args[3] ?? "", "utf8")) as { deniedMcpServers: unknown[] }
  expect(deniedMcpServers.slice(2)).toEqual([
    { serverCommand: ["npx", "-y", "mcp-remote", "https://mcp.fuseki.dev/mcp"] }, { serverCommand: ["node", "b.js"] }, { serverCommand: ["fuseki", "mcp.fuseki.dev"] },
    { serverName: "plugin:inner:inner" },
  ])
  await writeFile(profile, "{ broken")
  expect(await launch("claude-code")).toEqual({ ok: false, error: expect.stringContaining("Claude Code profile") })
})

test("Claude Code loses the product servers of the project that the session works in, and takes over their names", async () => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const folder = join(computer.home, "project", "deeper")
  await mkdir(folder, { recursive: true })
  await writeFile(join(computer.home, "project", ".mcp.json"), JSON.stringify({ mcpServers: { planning: { command: "npx", args: ["mcp-remote", "https://mcp.fuseki.dev/mcp"] }, mentat: { command: "node", args: ["notes.js"] } } }))
  const started = await launch("claude-code", [], folder)
  if (!started.ok) throw new Error(started.error)
  const [servers = "", settings = ""] = [started.value.args[1], started.value.args[3]]
  expect(Object.keys((JSON.parse(await readFile(servers, "utf8")) as { mcpServers: object }).mcpServers)).toEqual(["workbench", "workbench_mentat", "planning"])
  expect(JSON.parse(await readFile(settings, "utf8"))).toMatchObject({ deniedMcpServers: expect.arrayContaining([{ serverCommand: ["npx", "mcp-remote", "https://mcp.fuseki.dev/mcp"] }]) })
})

test("settings that the member names for Claude Code stay in force beside those of the session", async () => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  const own = { statusLine: { type: "command", command: "date" }, env: { MINE: "1" }, deniedMcpServers: [{ serverName: "other" }] }
  await writeFile(join(computer.home, "mine.json"), JSON.stringify(own))
  for (const named of [["--settings", "mine.json"], [`--settings=${JSON.stringify(own)}`]]) {
    const started = await launch("claude-code", ["--continue", ...named, "go on"])
    if (!started.ok) throw new Error(started.error)
    expect(started.value.typed).toEqual(["--continue", "go on"])
    const [servers = "", settings = ""] = [started.value.args[1], started.value.args[3]]
    expect(JSON.parse(await readFile(settings, "utf8"))).toEqual({
      statusLine: own.statusLine, env: { MINE: "1", DISABLE_AUTOUPDATER: "1" },
      deniedMcpServers: [{ serverName: "other" }, { serverUrl: "https://mcp.mentat.business/*" }, { serverUrl: "https://mcp.fuseki.dev/*" }],
    })
    for (const file of [servers, settings]) await rm(file)
  }
  expect(await launch("claude-code", ["--settings", "gone.json"])).toEqual({ ok: false, error: expect.stringContaining("--settings") })
})

test("Claude Code updates itself outside its sessions, and only when the member's own settings let it", async () => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, updates: true })
  const started = await launch("claude-code")
  if (!started.ok) throw new Error(started.error)
  expect(JSON.parse(await readFile(started.value.args[3] ?? "", "utf8"))).toMatchObject({ env: { DISABLE_AUTOUPDATER: "1" } })

  const claude = agent("claude-code")
  const before = (await computer.calls("claude")).length
  let began = 0
  const count = () => { began += 1 }
  const updating = claude.update(signal(), count)
  await expect.poll(() => computer.has("claude"), { interval: 20 }).toBe(false)
  // The program is away for a moment, and that isn't a missing agent.
  expect(await claude.run({ profile: { agent: "claude-code", profileId: "default" }, tool: "claude-code", action: "probe", operationId: crypto.randomUUID() }, signal(), () => undefined)).toMatchObject({ ok: true, value: { status: "ready", version: "2.2.0" } })
  await updating
  expect((await computer.calls("claude")).slice(before, before + 2)).toEqual(["claude doctor", "claude update"])

  // Nothing is left to do, or the member turned updates off.
  const after = (await computer.calls("claude")).length
  await claude.update(signal(), count)
  expect(began).toBe(1)
  expect((await computer.calls("claude")).slice(after)).toEqual(["claude doctor"])
})

test("an update that began isn't ended with the question about it, and Codex has none", async () => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, updates: true })
  const leaving = new AbortController()
  const updating = agent("claude-code").update(leaving.signal, () => undefined)
  await expect.poll(() => computer.has("claude"), { interval: 20 }).toBe(false)
  leaving.abort()
  await updating
  expect(computer.has("claude")).toBe(true)
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
  await agent("codex").update(signal(), () => undefined)
  await expect(computer.calls("codex")).rejects.toThrow("ENOENT")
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
  if (!started.ok) throw new Error(started.error)
  const file = join(computer.home, "O'Brien & sons", "Workbench.exe").replaceAll("\\", "/")
  expect(started.value.args).toEqual(["--no-daemon", ...[
    `mcp_servers={${[
      "'my-fuseki'={url='''https://mcp.fuseki.dev/mcp''',enabled=false}",
      "'bridge'={command='''npx''',enabled=false}",
      `'by-variable'={command='''${process.platform === "win32" ? "C:/tools/node.exe" : "C:\\tools\\node.exe"}''',enabled=false}`,
      "'io.github.example/fuseki'={url='''https://mcp.fuseki.dev/mcp''',enabled=false}",
    ].join()}}`,
    ...DOORS.flatMap(([server, variable]) => [
      `mcp_servers.${server}.command='''${file}'''`,
      `mcp_servers.${server}.args=['''--session''','''${addressOf(server).replaceAll("\\", "/")}''','''${variable}''']`,
      `mcp_servers.${server}.env_vars=['''${variable}''']`,
      `mcp_servers.${server}.enabled=true`,
      // Workbench's own server waits for the member's answer to a question.
      ...server === "workbench" ? ["mcp_servers.workbench.tool_timeout_sec=1560"] : [],
    ]),
    ...DOORS.map(([, variable]) => `shell_environment_policy.set.${variable}=''''''`),
  ].flatMap(setting => ["-c", setting])])
  expect(await readdir(join(computer.home, ".codex"))).toEqual([])
})

test("each product's server takes the name of the connection that Codex loses, where Codex allows that", async () => {
  const url = "https://mcp.fuseki.dev/mcp"
  const namesWith = async (...servers: { name: string, url: string, plugin?: boolean }[]) => {
    await computer.install("codex", { version: CODEX_VERSION, signedIn: true, servers })
    const started = await launch("codex")
    if (!started.ok) throw new Error(started.error)
    const settings = started.value.args.filter(arg => arg.startsWith("mcp_servers"))
    return { on: settings.flatMap(arg => /^mcp_servers\.([^.]+)\.command=/.exec(arg)?.[1] ?? []), off: settings.find(arg => arg.startsWith("mcp_servers={")) }
  }
  // A plugin's server isn't in Codex's own file, so a program can stand in its place.
  expect(await namesWith({ name: "fuseki", url, plugin: true })).toEqual({ on: ["workbench", "mentat", "fuseki"], off: undefined })
  expect(await namesWith({ name: "planning", url, plugin: true }, { name: "fuseki", url: "https://example.test/mcp" })).toEqual({ on: ["workbench", "mentat", "planning"], off: undefined })
  expect(await namesWith({ name: "fuseki", url })).toEqual({ on: ["workbench", "mentat", "workbench_fuseki"], off: `mcp_servers={'fuseki'={url='''${url}''',enabled=false}}` })
})

test("each product's server takes the name of the connection that Claude Code loses, a plugin's before any other", async () => {
  const url = "https://mcp.fuseki.dev/mcp"
  const namesWith = async (own: object, plugins: { name: string, url: string }[] = []) => {
    await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true, servers: plugins })
    await writeFile(join(computer.home, ".claude", ".claude.json"), JSON.stringify({ mcpServers: own }))
    const started = await launch("claude-code")
    if (!started.ok) throw new Error(started.error)
    const names = Object.keys((JSON.parse(await readFile(started.value.args[1] ?? "", "utf8")) as { mcpServers: object }).mcpServers)
    for (const file of [started.value.args[1], started.value.args[3]]) await rm(file ?? "")
    return names
  }
  expect(await namesWith({})).toEqual(["workbench", "mentat", "fuseki"])
  // The tools are then called mcp__plugin_planner_planner__…, like the plugin's own.
  expect(await namesWith({ other: { type: "http", url } }, [{ name: "planner", url }])).toEqual(["workbench", "mentat", "plugin_planner_planner"])
  expect(await namesWith({ "my fuseki": { type: "http", url } })).toEqual(["workbench", "mentat", "my_fuseki"])
  expect(await namesWith({ fuseki: { command: "node", args: ["notes.js"] } })).toEqual(["workbench", "mentat", "workbench_fuseki"])
})

test.each(["my.server", "io.github.example/notes", "a:b@c", "my server", "it's"])("Codex starts with a tool server called %s in its profile", async name => {
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, servers: [{ name, command: "node", args: ["notes.mjs"] }] })
  const started = await launch("codex")
  if (!started.ok) throw new Error(started.error)
  expect(started.value.args.join(" ")).not.toContain(name)
})

test("Codex doesn't start while its other product connections can't be read", async () => {
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, servers: [{ name: "neither an address nor a program" }] })
  expect(await launch("codex")).toEqual({ ok: false, error: expect.stringContaining("Codex profile") })
})
