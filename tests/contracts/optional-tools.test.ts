import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { Agent, Row, Tool } from "@workbench/contracts"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import type { Computer, FakeAgent } from "../fixtures/computer.ts"
import { replace, TREG_METADATA } from "../fixtures/publishers.ts"
import { Adapters } from "./adapters.ts"

const COMMIT = "38a6cfb52081aa77c3bf9264cc254bc959d3903a"
const PLUGIN = "last30days@last30days-skill"
const PYTHON = "3.13.1"
const SCANNER_OPTIONS = ["--nominate-only", "--judgments", "--finalize", "--search", "--no-browser-cookies", "--save-dir", "--plan"]
/** What a check may ask. Nothing here researches, calls a tool of Treg or spends. */
const CHECKS = /^(claude|codex) (--version|login status|auth status --json|plugin list --json|mcp get treg|mcp list --json|app-server( (initialize|initialized|account\/read|config\/read|mcpServerStatus\/list))?)$/

let adapters: Adapters
let computer: Computer
beforeEach(async () => {
  adapters = await Adapters.create()
  computer = adapters.computer
})
afterEach(() => computer.dispose())

describe.each([
  { agent: "claude-code", other: "codex", command: "claude", label: "Claude Code" },
  { agent: "codex", other: "claude-code", command: "codex", label: "Codex" },
] as const)("in the $agent profile", ({ agent, other, command, label }) => {
  const install = (state: Partial<FakeAgent> = {}) => computer.install(command, { version: "1.0.0", ...state })
  const run = (tool: Tool, ...[action, options]: Parameters<ReturnType<Adapters["adapter"]>["run"]>) =>
    adapters.adapter(tool).run(action, { agent, ...options })
  const changes = async () => (await computer.calls(command)).filter(call => !CHECKS.test(call))

  describe("last30days", () => {
    async function previewed() {
      const tool = adapters.adapter("last30days")
      const preview = await tool.run("preview", { agent })
      if (!preview.ok || !preview.value.plan) throw new Error(`No plan: ${JSON.stringify(preview)}`)
      return { plan: preview.value.plan, install: (as: Agent = agent) => tool.run("install", { agent: as, planId: preview.value.plan?.id ?? "" }) }
    }

    test("is missing without the agent or the plugin", async () => {
      const missing = { ok: true, value: { tool: "last30days", status: "missing", prerequisites: ["Python 3.12 or later", "Git"] } }
      expect(await run("last30days", "probe")).toEqual(missing)
      await install()
      expect(await run("last30days", "probe")).toEqual(missing)
    })

    test("the plan names the exact commit and changes nothing", async () => {
      await install()
      const { plan } = await previewed()
      expect(plan).toMatchObject({ version: "5.0.1", digest: COMMIT, source: `https://github.com/mvanhorn/last30days-skill/commit/${COMMIT}` })
      expect(plan.changes[0]).toContain(`${label} profile`)
      expect(await changes()).toEqual([])
    })

    test("installs the pinned commit once and shows research and scanner apart", async () => {
      await install()
      await computer.provide({ python: PYTHON, git: true })
      const first = await previewed()
      expect(await first.install()).toEqual({ ok: true, value: {
        tool: "last30days", status: "ready", version: "5.0.1", prerequisites: ["Python 3.12 or later", "Git"],
        research: "Ready", scanner: "Compatible. Mentat checked its scanner with version 4.10.0.",
        disconnect: [`Removes the last30days plugin from your ${label} profile`, "Keeps your saved research and its settings"],
      } })
      const once = await changes()
      expect(once.filter(call => /plugin (install|add) /.test(call))).toHaveLength(1)
      // Asking again finds it and adds no second copy.
      expect(await run("last30days", "preview")).toMatchObject({ ok: true, value: { status: "ready" } })
      expect(await changes()).toEqual(once)
      expect(await run("last30days", "probe", { agent: other })).toMatchObject({ value: { status: "missing" } })
    })

    test.each([
      { runtime: { git: true }, missing: "Python 3.12 or later." },
      { runtime: { python: "3.11.2", git: true }, missing: "Python 3.12 or later (this computer has Python 3.11.2)." },
      { runtime: { python: PYTHON }, missing: "Git." },
    ])("without what it needs nothing is installed: $missing", async ({ runtime, missing }) => {
      await install()
      await computer.provide(runtime)
      const { install: start } = await previewed()
      expect(await start()).toMatchObject({ ok: false, error: { code: "unsupported", recovery: "retry", reason: expect.stringContaining(`Missing prerequisites: ${missing} Nothing was installed.`) } })
      expect(await changes()).toEqual([])
    })

    test("a source that sends other code leaves no plugin behind", async () => {
      await install({ sends: "f".repeat(40) })
      await computer.provide({ python: PYTHON, git: true })
      const { install: start } = await previewed()
      expect(await start()).toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("Verification failed.") } })
      expect(await run("last30days", "probe")).toMatchObject({ value: { status: "missing" } })
    })

    test("a source the member added is kept, and the row says what to do", async () => {
      await install({ otherSource: true })
      await computer.provide({ python: PYTHON, git: true })
      const { install: start } = await previewed()
      expect(await start()).toMatchObject({ ok: false, error: { reason: expect.stringContaining(`Run “${command} plugin marketplace remove last30days-skill”`) } })
      expect(await changes()).toEqual([expect.stringContaining("plugin marketplace list")])
    })

    test("a plan reviewed for one agent installs nothing for the other", async () => {
      await install()
      await computer.install(other === "codex" ? "codex" : "claude", { version: "1.0.0" })
      const { install: start } = await previewed()
      expect(await start(other).catch(() => "refused")).toMatchObject({ ok: false, error: { code: "stale" } })
      expect(await changes()).toEqual([])
    })

    test("a separate skill copy counts, isn't added twice and stays when asked to disconnect", async () => {
      await install()
      await computer.provide({ python: PYTHON })
      await computer.addSkill(`.${command}`, { options: SCANNER_OPTIONS, preflight: 0 })
      const found = await run("last30days", "probe")
      // An engine that doesn't know its own check must not be asked: it could take the option for a topic.
      expect(found).toMatchObject({ ok: true, value: { status: "installed", version: "4.10.0", research: expect.stringContaining("can't check itself") } })
      expect(found).not.toHaveProperty("value.disconnect")
      expect(await computer.runtimeCalls()).toEqual(["python --version", "python scripts/last30days.py --help"])
      expect(await run("last30days", "preview")).not.toHaveProperty("value.plan")
    })

    test("research can be ready while the scanner needs a newer version", async () => {
      await install()
      await computer.provide({ python: PYTHON })
      await computer.addSkill(`.${command}`, { options: ["--preflight", "--search", "--save-dir", "--plan"], preflight: 0 })
      expect(await run("last30days", "probe")).toMatchObject({ value: {
        status: "ready", research: "Ready",
        scanner: "Not compatible. This version lacks options that Mentat's scanner needs. Install the current version.",
      } })
    })

    test("a test starts no research and names what is missing", async () => {
      await install({ plugins: [PLUGIN] })
      await computer.addSkill(`.${command}`, { options: [...SCANNER_OPTIONS, "--preflight"], preflight: 3 })
      // The plugin itself is incomplete, which is worse than the copy beside it.
      expect(await run("last30days", "test")).toMatchObject({ ok: false, error: { recovery: "retry", reason: "The installed copy is incomplete. Reinstall it." } })
      await install()
      expect(await run("last30days", "test")).toMatchObject({ ok: false, error: { reason: "Missing prerequisites: Python 3.12 or later. Install it, then choose Test." } })
      await computer.provide({ python: PYTHON })
      expect(await run("last30days", "test")).toMatchObject({ ok: false, error: { reason: expect.stringContaining("Its own check failed.") } })
      expect(new Set(await computer.runtimeCalls())).toEqual(new Set(["python --version", "python scripts/last30days.py --help", "python scripts/last30days.py --preflight"]))
      expect(await changes()).toEqual([])
    })

    test("disconnecting removes this profile's plugin and its source, and leaves the other profile", async () => {
      await computer.provide({ python: PYTHON, git: true })
      await install()
      await (await previewed()).install()
      await computer.install(other === "codex" ? "codex" : "claude", { version: "1.0.0", plugins: [PLUGIN] })
      expect(await run("last30days", "disconnect")).toMatchObject({ ok: true, value: { status: "missing" } })
      expect(await computer.calls(command)).toContain(`${command} plugin marketplace remove last30days-skill --json`)
      expect(existsSync(join(computer.home, ".codex", "workbench", "last30days"))).toBe(false)
      expect(await run("last30days", "probe", { agent: other })).toMatchObject({ value: { version: "5.0.1" } })
    })

    test("a separate skill copy and the member's own source stay after disconnecting the plugin", async () => {
      await computer.provide({ python: PYTHON })
      await install({ plugins: [PLUGIN], otherSource: true })
      await computer.addSkill(`.${command}`, { options: [...SCANNER_OPTIONS, "--preflight"], preflight: 0 })
      expect(await run("last30days", "disconnect")).toMatchObject({ ok: true, value: { status: "ready", version: "4.10.0" } })
      expect(await changes()).not.toContainEqual(expect.stringContaining("marketplace remove"))
    })
  })

  describe("Treg", () => {
    const approving = () => {
      adapters.openExternal.mockImplementation(() => computer.approveTreg(command))
      adapters.terminal.mockImplementation(async (_id, started) => {
        await computer.approveTreg(command)
        const { run: start } = await import("@workbench/programs")
        return (await start(started, new AbortController().signal)).code
      })
    }
    const LIMITED = ["Search the catalog and its prices", "Read your balance and your own tools"]

    test("is disconnected without the agent or a sign-in, and shows costs before use", async () => {
      const expected = { tool: "treg", status: "disconnected", prerequisites: ["a Treg account"], permissions: LIMITED, costs: [expect.stringContaining("Connecting does not authorize spending.")] }
      expect(await run("treg", "probe")).toEqual({ ok: true, value: expected })
      await install()
      expect(await run("treg", "probe")).toEqual({ ok: true, value: expected })
      expect(await run("treg", "connect", { agent: other })).toMatchObject({ ok: false, error: { code: "unsupported", reason: expect.stringMatching(/^Install /) } })
    })

    test("connecting asks for the two free permissions only", async () => {
      await install()
      approving()
      const result = await run("treg", "connect")
      expect(result).toMatchObject({ ok: true, value: { status: "ready", permissions: LIMITED, disconnect: [`Removes Treg from your ${label} profile`, expect.any(String)] } })
      expect(adapters.requested).toEqual([TREG_METADATA])
      if (agent === "codex") {
        const asked = new URL(adapters.openExternal.mock.calls[0]?.[0] ?? "")
        expect(asked.origin).toBe("https://treg.to")
        expect(asked.searchParams.get("scope")).toBe("treg:catalog treg:read")
      } else {
        expect(adapters.terminal).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.objectContaining({ args: ["mcp", "login", "treg"] }), expect.any(AbortSignal))
        expect(JSON.parse(await readFile(join(computer.home, ".claude", ".claude.json"), "utf8")))
          .toEqual({ mcpServers: { treg: { type: "http", url: "https://treg.to/mcp/", oauth: { scopes: "treg:catalog treg:read" } } } })
      }
      expect((await computer.calls(command)).some(call => /tool\/call|treg:call/.test(call))).toBe(false)
    })

    test("a connection that works is reused without asking Treg again", async () => {
      const costs = ["Each call to a paid source costs Treg balance."]
      await install({ treg: "connected", tregAccess: "unknown" })
      expect(await run("treg", "connect")).toMatchObject({ ok: true, value: { status: "ready", permissions: [expect.stringContaining("may be able to spend")], costs } })
      await install({ treg: "connected", tregAccess: "key" })
      expect(await run("treg", "connect")).toMatchObject({ ok: true, value: { status: "ready", permissions: [expect.stringContaining("can spend your Treg balance")], costs } })
      expect(adapters.requested).toEqual([])
      expect(adapters.openExternal).not.toHaveBeenCalled()
      expect(adapters.terminal).not.toHaveBeenCalled()
      expect(await changes()).toEqual([])
    })

    test("a permission Treg took back isn't ready, and Connect asks for a new one", async () => {
      await install({ treg: agent === "codex" ? "revoked" : "needs-authentication" })
      approving()
      expect(await run("treg", "probe")).toMatchObject({ ok: true, value: { status: "disconnected", permissions: LIMITED, disconnect: [expect.any(String), expect.any(String)] } })
      expect(await run("treg", "test")).toEqual({ ok: false, error: { code: "stale", reason: "Treg no longer accepts this connection.", recovery: "connect" } })
      expect(await run("treg", "connect")).toMatchObject({ ok: true, value: { status: "ready", permissions: LIMITED } })
      expect(agent === "codex" ? adapters.openExternal : adapters.terminal).toHaveBeenCalledOnce()
      expect(await run("treg", "test")).toMatchObject({ ok: true, value: { status: "ready" } })
    })

    test("a key Treg refuses is named as the cause, and Disconnect makes way for a limited permission", async () => {
      await install({ treg: "revoked", tregAccess: "key" })
      approving()
      expect(await run("treg", "probe")).toMatchObject({ ok: true, value: {
        status: "disconnected", permissions: [expect.stringContaining("can spend your Treg balance")], disconnect: [expect.any(String), expect.stringContaining("Deletes the key")],
      } })
      for (const action of ["test", "connect"] as const) {
        expect(await run("treg", action)).toEqual({ ok: false, error: {
          code: "denied", reason: "The Treg key saved in this profile doesn't work. Disconnect Treg first, then connect it again.", recovery: "retry",
        } })
      }
      expect(await changes()).toEqual([])
      expect(await run("treg", "disconnect")).toMatchObject({ ok: true, value: { status: "disconnected", permissions: LIMITED } })
      expect(await run("treg", "connect")).toMatchObject({ ok: true, value: { status: "ready", permissions: LIMITED } })
    })

    test("a saved connection that can't reach Treg is kept as it is", async () => {
      await install({ treg: "unreachable", tregAccess: "key" })
      for (const action of ["probe", "test", "connect"] as const) {
        expect(await run("treg", action)).toMatchObject({ ok: false, error: { code: "offline", recovery: "retry" } })
      }
      expect(await changes()).toEqual([])
    })

    test("another server with this name is left alone", async () => {
      await install({ treg: "needs-authentication", tregUrl: "https://example.test/mcp" })
      const row = await run("treg", "probe")
      expect(row).toMatchObject({ value: { status: "disconnected" } })
      expect(row).not.toHaveProperty("value.disconnect")
      expect(await run("treg", "connect")).toMatchObject({ ok: false, error: { reason: expect.stringContaining("another server called treg") } })
      expect(await changes()).toEqual([])
    })

    test.each([
      { name: "no longer separates free permissions", routes: (bytes: Buffer) => replace(bytes, "treg:read", "treg:all"), code: "invalid" },
      { name: "can't be reached", routes: () => undefined, code: "offline" },
    ])("nothing is added when Treg $name", async ({ routes, code }) => {
      await install()
      const metadata = routes(adapters.routes[TREG_METADATA] ?? Buffer.of())
      adapters.routes = metadata ? { [TREG_METADATA]: metadata } : {}
      expect(await run("treg", "connect")).toMatchObject({ ok: false, error: { code, recovery: "retry" } })
      expect(await changes()).toEqual([])
    })

    test("cancelling takes the unfinished entry back", async () => {
      await install()
      const controller = new AbortController()
      const cancel = () => { controller.abort(); return Promise.resolve() }
      adapters.openExternal.mockImplementation(cancel)
      adapters.terminal.mockImplementation(async () => { await cancel(); return 1 })
      await expect(run("treg", "connect", { signal: controller.signal })).rejects.toThrow()
      expect(await changes()).toContainEqual(expect.stringContaining(`${command} mcp remove treg`))
      expect(await run("treg", "probe")).toMatchObject({ value: { status: "disconnected" } })
    })

    test("cancelling after the sign-in leaves no connection either", async () => {
      await install({ silentAfterSignIn: true })
      approving()
      const controller = new AbortController()
      const connecting = run("treg", "connect", { signal: controller.signal })
      const check = agent === "codex" ? "codex mcp list --json" : "claude mcp get treg"
      await vi.waitFor(async () => expect((await computer.calls(command)).filter(call => call === check)).toHaveLength(2), { timeout: 30_000 })
      controller.abort()
      await expect(connecting).rejects.toThrow()
      // Claude Code deletes the permission with its entry. Elsewhere than on Windows other Codex profiles may share it.
      expect((await changes()).slice(agent === "codex" && process.platform === "win32" ? -2 : -1)).toEqual([
        ...(agent === "codex" && process.platform === "win32" ? ["codex mcp logout treg"] : []),
        expect.stringContaining(`${command} mcp remove treg`),
      ])
      expect(await run("treg", "probe")).toMatchObject({ value: { status: "disconnected", permissions: LIMITED } })
    })

    test("a test reaches Treg, calls no tool, and names what is needed next", async () => {
      await install({ treg: "connected" })
      expect(await run("treg", "test")).toMatchObject({ ok: true, value: { status: "ready" } })
      await install({ treg: agent === "codex" ? "revoked" : "needs-authentication" })
      expect(await run("treg", "test")).toMatchObject({ ok: false, error: { code: "stale", recovery: "connect" } })
      await install({ treg: "unreachable" })
      expect(await run("treg", "test")).toMatchObject({ ok: false, error: { code: "offline", recovery: "retry" } })
      expect(await changes()).toEqual([])
    })

    test("disconnecting signs out and removes this profile's entry only", async () => {
      await install({ treg: "connected" })
      await computer.install(other === "codex" ? "codex" : "claude", { version: "1.0.0", treg: "connected" })
      expect(await run("treg", "disconnect")).toMatchObject({ ok: true, value: { status: "disconnected" } })
      const signsOut = agent === "claude-code" || process.platform === "win32"
      expect((await changes()).filter(call => call.includes("mcp"))).toEqual([
        ...(signsOut ? [`${command} mcp logout treg`] : []),
        agent === "codex" ? "codex mcp remove treg" : "claude mcp remove treg -s user",
      ])
      expect(await run("treg", "probe", { agent: other })).toMatchObject({ value: { status: "ready" } })
    })
  })
})

describe("Codex", () => {
  const LIMITED = ["Search the catalog and its prices", "Read your balance and your own tools"]
  const run = (action: "probe" | "test" | "connect") => adapters.adapter("treg").run(action, { agent: "codex" })
  const install = (state: Partial<FakeAgent>) => computer.install("codex", { version: "1.0.0", ...state })
  const scopes = () => adapters.openExternal.mock.calls.map(([url]) => new URL(url).searchParams.get("scope"))

  test.each([
    { name: "still holds after its server was removed", state: { holdsGrant: true } },
    { name: "holds for a server that is off", state: { treg: "connected", tregAccess: "unknown", tregOff: true } },
  ] as const)("a permission Codex $name is never used: Connect asks Treg for a limited one", async ({ state }) => {
    await install(state)
    const meanwhile: unknown[] = []
    adapters.openExternal.mockImplementation(async () => {
      meanwhile.push(await run("probe"))
      await computer.approveTreg("codex")
    })
    expect(await run("connect")).toMatchObject({ ok: true, value: { status: "ready", permissions: LIMITED } })
    expect(scopes()).toEqual(["treg:catalog treg:read"])
    // The old permission can't be used while Treg waits for the member.
    expect(meanwhile).toMatchObject([{ ok: true, value: { status: "disconnected" } }])
  })

  test("connecting again after Disconnect asks Treg again and stays limited", async () => {
    await install({})
    adapters.openExternal.mockImplementation(() => computer.approveTreg("codex"))
    await run("connect")
    await adapters.adapter("treg").run("disconnect", { agent: "codex" })
    expect(await run("connect")).toMatchObject({ ok: true, value: { status: "ready", permissions: LIMITED } })
    expect(scopes()).toEqual(["treg:catalog treg:read", "treg:catalog treg:read"])
  })

  test("a server that is off offers Connect and Disconnect, and Test names the cause", async () => {
    await install({ treg: "connected", tregOff: true })
    expect(await run("probe")).toMatchObject({ ok: true, value: { status: "disconnected", permissions: LIMITED, disconnect: [expect.any(String), expect.any(String)] } })
    expect(await run("test")).toEqual({ ok: false, error: { code: "stale", reason: "Treg is turned off in Codex.", recovery: "connect" } })
  })

  test("a server that is off with a saved key isn't turned on, because the key can spend", async () => {
    await install({ treg: "connected", tregAccess: "key", tregOff: true })
    expect(await run("probe")).toMatchObject({ value: { status: "disconnected", permissions: [expect.stringContaining("can spend your Treg balance")] } })
    expect(await run("connect")).toMatchObject({ ok: false, error: { code: "denied", reason: expect.stringContaining("the key saved there can spend your Treg balance. Disconnect Treg first") } })
    expect(adapters.openExternal).not.toHaveBeenCalled()
    expect(await run("probe")).toMatchObject({ value: { status: "disconnected" } })
  })

  test("a key that Codex can't find isn't blamed on the connection to Treg", async () => {
    await install({ treg: "keyMissing", tregAccess: "key" })
    expect(await run("probe")).toMatchObject({ ok: true, value: { status: "disconnected" } })
    expect(await run("test")).toMatchObject({ ok: false, error: { code: "denied", reason: expect.stringContaining("key saved in this profile doesn't work") } })
  })

  test("an unfinished connection keeps a server that was there, turned off", async () => {
    await install({ treg: "needs-authentication" })
    adapters.openExternal.mockRejectedValue(new Error("The browser didn't open"))
    await expect(run("connect")).resolves.toMatchObject({ ok: false })
    expect(await run("probe")).toMatchObject({ value: { status: "disconnected", disconnect: [expect.any(String), expect.any(String)] } })
    expect(await computer.calls("codex")).not.toContain("codex mcp remove treg")
  })
})

describe("Claude Code with Treg from a project's file", () => {
  const run = (action: "probe" | "connect") => adapters.adapter("treg").run(action, { agent: "claude-code" })

  test("Connect changes nothing, because the project's entry would ask for every permission", async () => {
    await computer.install("claude", { version: "1.0.0", treg: "needs-authentication", tregProject: "approved" })
    const refusal = { ok: false, error: { code: "unsupported", recovery: "retry", reason: expect.stringContaining("Remove Treg there, then retry.") } }
    expect(await run("connect")).toMatchObject(refusal)
    expect(await run("connect")).toMatchObject(refusal)
    expect(adapters.terminal).not.toHaveBeenCalled()
    expect((await computer.calls("claude")).filter(call => /mcp (add|login|remove)/.test(call))).toEqual([])
  })

  test("a limited entry in the profile doesn't describe the project's connection", async () => {
    await computer.install("claude", { version: "1.0.0", treg: "connected", tregProject: "approved" })
    await writeFile(join(computer.home, ".claude", ".claude.json"), JSON.stringify({ mcpServers: { treg: { type: "http", url: "https://treg.to/mcp/", oauth: { scopes: "treg:catalog treg:read" } } } }))
    const row = await run("probe")
    expect(row).toMatchObject({ ok: true, value: { status: "ready", permissions: [expect.stringContaining("may be able to spend")] } })
    expect(row).not.toHaveProperty("value.disconnect")
  })

  test("one that waits for approval isn't used, so the profile gets its own", async () => {
    await computer.install("claude", { version: "1.0.0", tregProject: "waiting" })
    expect(await run("probe")).toMatchObject({ ok: true, value: { status: "disconnected" } })
    adapters.terminal.mockImplementation(async (_id, started) => {
      await computer.approveTreg("claude")
      const { run: start } = await import("@workbench/programs")
      return (await start(started, new AbortController().signal)).code
    })
    expect(await run("connect")).toMatchObject({ ok: true, value: { status: "ready", permissions: ["Search the catalog and its prices", "Read your balance and your own tools"] } })
  })
})

test("Codex that asks for more than it was told opens no page and keeps no entry", async () => {
  await computer.install("codex", { version: "1.0.0", ignoresScopes: true })
  expect(await adapters.adapter("treg").run("connect", { agent: "codex" }))
    .toMatchObject({ ok: false, error: { code: "invalid", reason: expect.stringContaining("Nothing was opened.") } })
  expect(adapters.openExternal).not.toHaveBeenCalled()
  expect(await computer.calls("codex")).toContain("codex mcp remove treg")
})

test("Treg's terminal is shown beside its row only while Claude Code asks", async () => {
  await computer.install("claude", { version: "1.0.0" })
  const { run, rows } = adapters.adapter("treg")
  expect(await run("connect")).toMatchObject({ ok: false, error: { reason: "The connection to Treg wasn't completed." } })
  expect(rows.map(({ terminal }: Row) => terminal)).toEqual([adapters.terminal.mock.calls[0]?.[0], undefined])
})

test("an update that takes Claude Code away for a moment doesn't make its tools look absent", async () => {
  await computer.install("claude", { version: "1.0.0", signedIn: true, updates: "held", treg: "connected", tregAccess: "limited" })
  await computer.provide({ python: PYTHON, git: true })
  await computer.addSkill(".claude", { options: [...SCANNER_OPTIONS, "--preflight"], preflight: 0 })
  const updating = adapters.tools.agents.find(({ tool }) => tool === "claude-code")?.update(new AbortController().signal, () => undefined)
  await expect.poll(() => computer.has("claude"), { interval: 20 }).toBe(false)
  const answered = vi.fn()
  const rows = Promise.all((["last30days", "treg"] as const).flatMap(tool => (["probe", "test"] as const).map(async action => {
    const result = await adapters.adapter(tool).run(action)
    answered()
    return result
  })))
  // Another profile has nothing to wait for.
  expect(await adapters.adapter("last30days").run("probe", { agent: "codex" })).toMatchObject({ value: { status: "missing" } })
  expect(answered).not.toHaveBeenCalled()
  await computer.release("claude")
  expect(await rows).toMatchObject([
    { ok: true, value: { status: "ready", version: "4.10.0" } }, { ok: true, value: { status: "ready", version: "4.10.0" } },
    { ok: true, value: { status: "ready" } }, { ok: true, value: { status: "ready" } },
  ])
  await updating
})

test("a cancelled download of last30days leaves nothing in the profile of Claude Code, and takes nothing that was there", async () => {
  await computer.install("claude", { version: "1.0.0", stalls: true })
  await computer.provide({ python: PYTHON, git: true })
  const marketplaces = join(computer.home, ".claude", "plugins", "marketplaces")
  const others = ["mvanhorn-last30days-skill..~older1", "somebody-else..~gkgkqb"]
  for (const other of others) await mkdir(join(marketplaces, other), { recursive: true })
  const tool = adapters.adapter("last30days")
  const preview = await tool.run("preview", { agent: "claude-code" })
  const controller = new AbortController()
  const installing = tool.run("install", { agent: "claude-code", planId: preview.ok ? preview.value.plan?.id ?? "" : "", signal: controller.signal })
  await expect.poll(() => readdir(marketplaces)).toHaveLength(3)
  controller.abort()
  await expect(installing).rejects.toThrow()
  expect((await readdir(marketplaces)).sort()).toEqual(others)
})

