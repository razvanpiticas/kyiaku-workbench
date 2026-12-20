import type { Agent, Failure, Profile, Result, Row, Session as SessionState, Settings } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { Session, type SessionAgent } from "./session.ts"
import { PROBE_TIMEOUT_MS } from "./setup.ts"
import type { TerminalCommand } from "./terminals.ts"

const claude: Profile = { agent: "claude-code", profileId: "default" }
const codex: Profile = { agent: "codex", profileId: "default" }
const signedOut: Failure = { code: "denied", reason: "signed out", recovery: "signIn" }

type Launch = SessionAgent["launch"]
const ready = (file: string): Launch => () => Promise.resolve({ ok: true, value: { file, args: [], env: {}, cwd: "/checks" } })

/** A check that ends only when its signal does. */
const endless = (): Launch => vi.fn<Launch>((_link, signal) => new Promise((_resolve, reject) => {
  signal.addEventListener("abort", () => reject(signal.reason))
}))

function sessionWith(launches: Partial<Record<Agent, Launch>>) {
  const events: SessionState[] = []
  const failures: unknown[] = []
  const observed: unknown[] = []
  const order: string[] = []
  let exit: (code: number) => void = () => undefined
  const run = vi.fn((_id: string, command: TerminalCommand, signal: AbortSignal) => new Promise<number>((resolve, reject) => {
    order.push(`open ${command.file}`)
    exit = resolve
    signal.addEventListener("abort", () => {
      order.push(`close ${command.file}`)
      reject(signal.reason)
    })
  }))
  const begin = vi.fn((_profile: Profile): Promise<Result<Settings>> => Promise.resolve({
    ok: true, value: { schema: 1, deviceId: "", setup: "continued", large: false, enabled: false, products: [] },
  }))
  const links = { open: 0, closed: 0 }
  const update = vi.fn<SessionAgent["update"]>().mockResolvedValue()
  const tools = {
    open: vi.fn((_profile: Profile) => {
      links.open += 1
      return Promise.resolve({
        link: { file: "workbench", args: [], variable: { name: "V", value: "v" }, folder: "/link", secretFile: () => Promise.resolve("/link/secret") },
        close: () => {
          links.closed += 1
          return Promise.resolve()
        },
      })
    }),
  }
  const session = new Session({
    tools,
    agents: Object.entries(launches).map(([tool, launch]) => ({ tool: tool as Agent, launch, update })),
    terminals: { run },
    preferences: { begin },
    folder: "/workspace",
    publish: state => events.push(state),
    observed: (profile, row) => observed.push([profile, row]),
    log: { failure: entry => failures.push(entry) },
  })
  return { session, events, failures, observed, order, run, begin, update, tools, links, exit: (code: number) => exit(code) }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test("a ready agent starts in the session folder and setup is finished", async () => {
  const { session, events, run, begin } = sessionWith({ "claude-code": ready("claude") })
  const started = await session.start(claude)
  expect(started).toEqual({ ok: true, value: { id: expect.any(String), profile: claude } })
  expect(begin).toHaveBeenCalledExactlyOnceWith(claude)
  expect(run.mock.calls[0]?.[1]).toMatchObject({ file: "claude", cwd: "/workspace" })
  expect(events).toEqual([started.ok && started.value])
})

test("an agent that isn't ready starts nothing and changes no setting", async () => {
  const { session, events, run, begin } = sessionWith({ codex: () => Promise.resolve({ ok: false, error: signedOut }) })
  expect(await session.start(codex)).toEqual({ ok: false, error: signedOut })
  expect(begin).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
  expect(events).toEqual([])
})

test("what the check found is passed on, also when it refuses", async () => {
  const row: Row = { tool: "codex", status: "installed", prerequisites: [] }
  const { session, observed } = sessionWith({
    codex: (_link, _signal, report) => {
      report(row)
      return Promise.resolve({ ok: false, error: signedOut })
    },
  })
  await session.start(codex)
  expect(observed).toEqual([[codex, row]])
})

test("a start can be given up while the agent is checked, and the running agent stays", async () => {
  const { session, order, begin, failures } = sessionWith({ "claude-code": ready("claude"), codex: endless() })
  await session.start(claude)
  const starts = [session.start(codex), session.start(codex)]
  await session.cancelStart()
  for (const start of starts) expect(await start).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(order).toEqual(["open claude"])
  expect(begin).toHaveBeenCalledOnce()
  expect(failures).toEqual([])
  // Without a start there is nothing to give up.
  await session.cancelStart()
  expect(session.latest).toMatchObject({ profile: claude })
})

test("an agent counts as starting until it runs, is refused or is given up", async () => {
  const checked = Promise.withResolvers<undefined>()
  const { session } = sessionWith({
    "claude-code": async (...args) => {
      await checked.promise
      return ready("claude")(...args)
    },
    codex: endless(),
  })
  expect(session.starting).toBeUndefined()
  const start = session.start(claude)
  expect(session.starting).toBe("claude-code")
  checked.resolve(undefined)
  await start
  expect(session.starting).toBeUndefined()

  const given = session.start(codex)
  expect(session.starting).toBe("codex")
  const cancelled = session.cancelStart()
  // It may still be stopping its check, and a restart takes nothing from it any more.
  expect(session.starting).toBeUndefined()
  await Promise.all([given, cancelled])
  expect(session.starting).toBeUndefined()
})

test("a start given up while the old agent closes starts nothing either", async () => {
  const { session, run } = sessionWith({ "claude-code": ready("claude"), codex: ready("codex") })
  run.mockImplementationOnce((_id, _command, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => {
      void session.cancelStart()
      reject(signal.reason)
    })
  }))
  await session.start(claude)
  expect(await session.start(codex)).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(run).toHaveBeenCalledOnce()
})

test("the agent is brought up to date once it runs, and neither its end nor a failure touches the other", async () => {
  const { session, order, update, failures } = sessionWith({ "claude-code": ready("claude") })
  update.mockImplementationOnce(() => {
    order.push("update")
    return Promise.reject(new Error("no network"))
  })
  await session.start(claude)
  await vi.waitFor(() => expect(failures).toEqual([{ agent: "claude-code", step: "update", error: expect.any(Error) }]))
  expect(order).toEqual(["open claude", "update"])
  await session.start(claude)
  expect(update).toHaveBeenCalledOnce()
  await session.dispose()
  expect(update.mock.calls[0]?.[0].aborted).toBe(true)
})

test("an agent counts as updating from the moment its program is replaced, also after its session ended", async () => {
  const { session, update, exit } = sessionWith({ "claude-code": ready("claude"), codex: ready("codex") })
  const replaced = Promise.withResolvers<undefined>()
  let begin: () => void = () => undefined
  update.mockImplementationOnce((_signal, began) => {
    begin = began
    return replaced.promise
  })
  await session.start(claude)
  expect(session.updating).toEqual([])
  begin()
  expect(session.updating).toEqual(["claude-code"])
  exit(0)
  await session.start(codex)
  // Codex has no update of its own, and that says nothing about the other agent.
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2))
  expect(session.updating).toEqual(["claude-code"])
  replaced.resolve(undefined)
  await vi.waitFor(() => expect(session.updating).toEqual([]))
})

test("another agent can start right after a start was given up", async () => {
  const { session, order } = sessionWith({ "claude-code": ready("claude"), codex: endless() })
  const given = session.start(codex)
  void session.cancelStart()
  expect(await session.start(claude)).toMatchObject({ ok: true })
  expect(await given).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(order).toEqual(["open claude"])
})

test("a check that answers although it was given up starts nothing", async () => {
  let answer: () => void = () => undefined
  const late: Launch = () => new Promise(resolve => {
    answer = () => resolve({ ok: true, value: { file: "codex", args: [], env: {}, cwd: "/checks" } })
  })
  const { session, run, begin } = sessionWith({ codex: late })
  const started = session.start(codex)
  const given = session.cancelStart()
  answer()
  await given
  expect(await started).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(begin).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})

test("asking twice starts one session", async () => {
  const { session, run } = sessionWith({ "claude-code": ready("claude") })
  const [first, second] = await Promise.all([session.start(claude), session.start(claude)])
  expect(second).toEqual(first)
  expect(await session.start(claude)).toEqual(first)
  expect(run).toHaveBeenCalledOnce()
})

test("another agent replaces the session only after it proved ready", async () => {
  const refused = sessionWith({ "claude-code": ready("claude"), codex: () => Promise.resolve({ ok: false, error: signedOut }) })
  await refused.session.start(claude)
  expect(await refused.session.start(codex)).toMatchObject({ ok: false })
  expect(refused.order).toEqual(["open claude"])

  const { session, order, events } = sessionWith({ "claude-code": ready("claude"), codex: ready("codex") })
  await session.start(claude)
  await session.start(codex)
  expect(order).toEqual(["open claude", "close claude", "open codex"])
  expect(events.map(({ profile, exitCode }) => [profile.agent, exitCode])).toEqual([["claude-code", undefined], ["claude-code", -1], ["codex", undefined]])
})

test("an ended session keeps its exit code and can start again", async () => {
  const { session, exit, run } = sessionWith({ "claude-code": ready("claude") })
  await session.start(claude)
  exit(2)
  await vi.waitFor(() => expect(session.latest).toMatchObject({ profile: claude, exitCode: 2 }))
  await session.start(claude)
  expect(run).toHaveBeenCalledTimes(2)
  expect(session.latest).not.toHaveProperty("exitCode")
})

test("a settings file that can't be written keeps the agent from starting", async () => {
  const { session, begin, run } = sessionWith({ "claude-code": ready("claude") })
  const refusal: Failure = { code: "denied", reason: "disk full", recovery: "retry" }
  begin.mockResolvedValueOnce({ ok: false, error: refusal })
  expect(await session.start(claude)).toEqual({ ok: false, error: refusal })
  expect(run).not.toHaveBeenCalled()
})

test("a check that never answers ends with Retry, and an unexpected error is logged without its details", async () => {
  const silent = sessionWith({ codex: (_link, signal) => Promise.reject(signal.reason) })
  // AbortSignal.timeout runs on the real clock, so the test hands out one that already ended.
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort())
  const waiting = silent.session.start(codex)
  expect(await waiting).toMatchObject({ ok: false, error: { code: "timeout", recovery: "retry" } })
  expect(timeout).toHaveBeenCalledWith(PROBE_TIMEOUT_MS)
  timeout.mockRestore()

  const broken = sessionWith({ codex: () => Promise.reject(new Error("secret path")) })
  const result = await broken.session.start(codex)
  expect(result).toMatchObject({ ok: false, error: { code: "uncertain" } })
  expect(JSON.stringify(result)).not.toContain("secret")
  expect(broken.failures).toHaveLength(1)
})

test("leaving closes the agent, and nothing starts afterwards", async () => {
  const { session, order } = sessionWith({ "claude-code": ready("claude") })
  await session.start(claude)
  await session.dispose()
  expect(order).toEqual(["open claude", "close claude"])
  expect(await session.start(claude)).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(order).toHaveLength(2)
})

test("the session's tools open before the agent and are cut off when it ends, however it ends", async () => {
  const { session, links, tools, exit, events } = sessionWith({ "claude-code": ready("claude"), codex: ready("codex") })
  await session.start(claude)
  expect(tools.open).toHaveBeenCalledExactlyOnceWith(claude)
  expect(links).toEqual({ open: 1, closed: 0 })
  exit(0)
  await vi.waitFor(() => expect(events).toHaveLength(2))
  expect(links).toEqual({ open: 1, closed: 1 })
  await session.start(claude)
  await session.start(codex)
  expect(links).toEqual({ open: 3, closed: 2 })
  await session.dispose()
  expect(links).toEqual({ open: 3, closed: 3 })
})

test("a start that comes to nothing leaves no way in", async () => {
  const refused = sessionWith({ codex: () => Promise.resolve({ ok: false, error: signedOut }) })
  await refused.session.start(codex)
  expect(refused.links).toEqual({ open: 1, closed: 1 })
  const broken = sessionWith({ codex: () => Promise.reject(new Error()) })
  await broken.session.start(codex)
  expect(broken.links).toEqual({ open: 1, closed: 1 })
  const unsaved = sessionWith({ codex: ready("codex") })
  unsaved.begin.mockResolvedValueOnce({ ok: false, error: signedOut })
  await unsaved.session.start(codex)
  expect(unsaved.links).toEqual({ open: 1, closed: 1 })
})

test("without its tools an agent doesn't start", async () => {
  const { session, tools, run, failures } = sessionWith({ codex: ready("codex") })
  tools.open.mockRejectedValueOnce(new Error("no pipe"))
  expect(await session.start(codex)).toMatchObject({ ok: false, error: { code: "uncertain", recovery: "retry" } })
  expect(run).not.toHaveBeenCalled()
  expect(failures).toHaveLength(1)
})
