import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { Agent, SessionLink } from "@workbench/contracts"
import { afterEach, beforeEach, describe, expect, test } from "vitest"

import { UnattendedAgents } from "../../apps/desktop/src/infrastructure/routines/unattended-agents.ts"
import type { Computer } from "../fixtures/computer.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"
import { Adapters } from "./adapters.ts"

const PROMPT = "You run the routine \"Nightly linker\" on the project \"Shop\".\nNobody is watching.\n"
const TREG = { id: "treg", origin: "https://treg.to" }
const PRODUCTS = ["mentat", "fuseki"]
const variableOf = (server: string) => `WORKBENCH_SESSION_${server.toUpperCase()}`

let adapters: Adapters
let computer: Computer
let folder: string
beforeEach(async () => {
  adapters = await Adapters.create()
  computer = adapters.computer
  folder = await computer.folder("work")
})
afterEach(() => computer.dispose())

/** A run has the products' tools and none of Workbench's own. */
async function link(): Promise<SessionLink> {
  const place = join(computer.home, "run")
  await mkdir(place, { recursive: true })
  return {
    file: join(place, "Workbench.exe"), folder: place,
    doors: PRODUCTS.map(server => ({
      server, args: ["--session", `/tmp/${server}.sock`, variableOf(server)], variable: { name: variableOf(server), value: `secret of ${server}` },
      secretFile: () => Promise.resolve(`/private/${server}.secret`),
    })),
  }
}

async function work(tool: Agent, { without = [], signal = new AbortController().signal }: { without?: readonly (typeof TREG)[], signal?: AbortSignal } = {}) {
  const agent = adapters.tools.agents.find(candidate => candidate.tool === tool)
  if (!agent) throw new Error(`No adapter for ${tool}`)
  return agent.work({ prompt: PROMPT, link: await link(), folder, without }, signal)
}

/** The arguments of the last piece of work behind the ones that connect it. */
const ownArguments = async (command: "claude" | "codex", first: string) => {
  const args = (await computer.work(command)).at(-1)?.args ?? []
  return args.slice(args.indexOf(first))
}

describe.each([
  { tool: "claude-code", command: "claude", version: CLAUDE_VERSION, name: "Claude Code", reason: "Not logged in · Please run /login" },
  { tool: "codex", command: "codex", version: CODEX_VERSION, name: "Codex", reason: "Not logged in. Run `codex login` or set CODEX_API_KEY." },
] as const)("$name", ({ tool, command, version, name, reason }) => {
  test("does one piece of work in its folder, told on its input and never in an argument", async () => {
    await computer.install(command, { version, signedIn: true })
    expect(await work(tool)).toEqual({ ok: true, value: undefined })
    const [started, ...more] = await computer.work(command)
    expect(more).toEqual([])
    expect(started).toMatchObject({ folder, prompt: PROMPT })
    expect(started?.args.join(" ")).not.toMatch(/Nightly|secret of/)
  })

  test("a failure comes with the agent's own reason", async () => {
    await computer.install(command, { version, work: "failed" })
    expect(await work(tool)).toEqual({ ok: false, error: { code: "uncertain", reason, recovery: "retry" } })
  })

  test("one that isn't there says so", async () => {
    expect(await work(tool)).toEqual({ ok: false, error: { code: "unsupported", reason: `${name} isn't installed any more.`, recovery: "review" } })
  })

  test("stopping ends the agent, and nothing of it goes on", async () => {
    await computer.install(command, { version, signedIn: true, work: "held" })
    const stop = new AbortController()
    const working = work(tool, { signal: stop.signal })
    void working.catch(() => undefined)
    await expect.poll(async () => (await computer.work(command)).length, { timeout: 15_000 }).toBe(1)
    const [started] = await computer.work(command)
    stop.abort()
    await expect(working).rejects.toThrow()
    expect(() => process.kill(started?.pid ?? 0, 0)).toThrow()
  })
})

test("Claude Code decides by itself, is asked nothing and keeps no session", async () => {
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await work("claude-code")
  expect(await ownArguments("claude", "-p")).toEqual(["-p", "--permission-mode", "auto", "--permission-prompts", "none", "--output-format", "json", "--no-session-persistence"])
})

test("Codex may write in its folder and reach the web, and needs no approval for the products' tools alone", async () => {
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, servers: [{ name: "own", command: "npx", args: ["notes"] }] })
  await work("codex")
  expect(await ownArguments("codex", "exec")).toEqual([
    "exec", "--skip-git-repo-check", "--ephemeral", "--sandbox", "workspace-write", "-c", "sandbox_workspace_write.network_access=true",
    // Codex takes the sandbox above for "read-only" on Windows unless it is told which one to use.
    ...process.platform === "win32" ? ["-c", "windows.sandbox='''unelevated'''"] : [], "-",
  ])
  const settings = (await computer.work("codex"))[0]?.args ?? []
  expect(settings[0]).toBe("--no-daemon")
  expect(settings.filter(setting => setting.includes("approval"))).toEqual(PRODUCTS.map(server => `mcp_servers.${server}.default_tools_approval_mode='''approve'''`))
})

test("servers that this work goes without are off, under whatever name the profile has them", async () => {
  const [paid, free] = [{ url: "https://treg.to/mcp/" }, { url: "https://example.test/mcp" }]
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await writeFile(join(computer.home, ".claude", ".claude.json"), JSON.stringify({ mcpServers: { data: { type: "http", ...paid }, notes: { type: "http", ...free }, bridge: { command: "npx", args: ["mcp-remote", paid.url] } } }))
  await work("claude-code", { without: [TREG] })
  const settings = JSON.parse(await readFile(join(computer.home, "run", "settings.json"), "utf8")) as { deniedMcpServers: unknown[] }
  expect(settings.deniedMcpServers).toEqual([
    { serverUrl: "https://mcp.mentat.business/*" }, { serverUrl: "https://mcp.fuseki.dev/*" }, { serverUrl: "https://treg.to/*" }, { serverCommand: ["npx", "mcp-remote", paid.url] },
  ])

  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, servers: [{ name: "data", ...paid }, { name: "notes", ...free }] })
  await work("codex", { without: [TREG] })
  await work("codex")
  const off = (await computer.work("codex")).map(({ args }) => args.find(arg => arg.startsWith("mcp_servers={")))
  expect(off).toEqual([`mcp_servers={'data'={url='''${paid.url}''',enabled=false}}`, undefined])
  expect(await readdir(join(computer.home, ".codex"))).toEqual([])
})

test("a routine works in a folder of its own that goes with it, and without the paid services that its instructions don't name", async () => {
  const treg = "https://treg.to/mcp/"
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true, servers: [{ name: "data", url: treg }] })
  let closed = 0
  const agents = new UnattendedAgents({
    agents: adapters.tools.agents, folder: computer.temp,
    open: async () => ({ link: await link(), close: () => Promise.resolve(void (closed += 1)) }),
  })
  const signal = new AbortController().signal
  expect(await agents.ready("codex", signal)).toEqual({ ok: true, value: undefined })
  for (const paidServices of [[], ["Treg"]]) await agents.work({ agent: "codex", product: "mentat", account: "member", prompt: PROMPT, paidServices }, signal)

  const [free, paid] = await computer.work("codex")
  const offIn = (args: readonly string[] = []) => args.find(arg => arg.startsWith("mcp_servers={"))
  expect(offIn(free?.args)).toBe(`mcp_servers={'data'={url='''${treg}''',enabled=false}}`)
  expect(offIn(paid?.args)).toBeUndefined()
  expect(free?.folder).not.toBe(paid?.folder)
  expect((await readdir(computer.temp)).filter(name => name.startsWith("work-"))).toEqual([])
  expect(closed).toBe(2)
})

test("what keeps an agent from working is told by its kind, and to the product in the agent's own words", async () => {
  const agents = new UnattendedAgents({ agents: adapters.tools.agents, folder: computer.temp, open: () => Promise.reject(new Error("Nothing starts here")) })
  const signal = new AbortController().signal
  expect(await agents.standing("claude-code", signal)).toEqual({ need: { kind: "missing", agent: "claude-code" } })
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: false })
  expect(await agents.standing("claude-code", signal)).toEqual({ need: { kind: "signedOut", agent: "claude-code" } })
  expect(await agents.ready("claude-code", signal)).toMatchObject({ ok: false, error: { reason: "Claude Code is signed out." } })
  // A session would still take it, because somebody is there to answer its questions.
  await computer.install("claude", { version: "2.1.258", signedIn: true, email: "payer@example.test" })
  expect(await agents.standing("claude-code", signal)).toEqual({ account: "payer@example.test", need: { kind: "tooOld", agent: "claude-code", version: "2.1.258", least: "2.1.259" } })
  expect(await agents.ready("claude-code", signal)).toMatchObject({ ok: false, error: { reason: "Claude Code 2.1.258 is too old. It needs 2.1.259 or later." } })
  await computer.install("claude", { version: "2.1.259", signedIn: true })
  expect(await agents.standing("claude-code", signal)).not.toHaveProperty("need")
})
