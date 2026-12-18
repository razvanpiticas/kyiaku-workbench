import { execFile } from "node:child_process"
import { chmod, readdir } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { createAgentTools, type AgentHost } from "@workbench/agents"
import type { Agent, Row, SetupAction, SetupRequest, Tool } from "@workbench/contracts"
import { afterEach, beforeEach, expect, describe, test, vi } from "vitest"

import { Computer } from "../fixtures/computer.ts"
import { CLAUDE_MANIFEST, CLAUDE_VERSION, claudeBinary, CODEX_MIRROR, CODEX_VERSION, codexInstaller, recordedPublishers, replace, type Routes } from "../fixtures/publishers.ts"

let computer: Computer
let routes: Routes
let requested: string[]
/** The checklist gives up on a check after this long. */
const PROBE_LIMIT_MS = 15_000
const openExternal = vi.fn<AgentHost["openExternal"]>()

beforeEach(async () => {
  computer = await Computer.create()
  routes = await recordedPublishers()
  requested = []
  openExternal.mockReset().mockResolvedValue()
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
    neutralFolder: computer.home,
    downloadFolder: join(computer.data, "downloads"),
    version: "0.1.0",
  }
}

function adapter(tool: Tool, agentHost = host()) {
  const found = createAgentTools(agentHost).find(candidate => candidate.tool === tool)
  if (!found) throw new Error(`No adapter for ${tool}`)
  const rows: Row[] = []
  const run = (action: SetupAction, options: { agent?: Agent, planId?: string, signal?: AbortSignal } = {}) => {
    const request: SetupRequest = {
      profile: { agent: options.agent ?? "claude-code", profileId: "default" },
      tool, action, operationId: crypto.randomUUID(),
      ...(options.planId !== undefined && { planId: options.planId }),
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
    expect(await adapter(tool).run("probe")).toEqual({ ok: true, value: { tool, status: "installed", version, prerequisites } })
  })

  test("is ready with its own account once signed in", async () => {
    await computer.install(command, { version, signedIn: true })
    expect(await adapter(tool).run("probe")).toMatchObject({ ok: true, value: { status: "ready", version, accountLabel: "member@example.test" } })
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
    await expect.poll(() => computer.calls("codex").catch(() => []), { timeout: 5000 }).toContain(`codex app-server ${last}`)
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
