import type { Profile, Result, Row, RowEvent, SetupAction, SetupRequest, Tool } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { PROBE_TIMEOUT_MS, Setup, type SetupTool } from "./setup.ts"

const profile: Profile = { agent: "claude-code", profileId: "default" }
const missing: Row = { tool: "codex", status: "missing", prerequisites: [] }
const installed: Row = { ...missing, status: "installed", version: "1.0.0" }

type Run = SetupTool["run"]

/** An operation the test finishes by hand. Like a real adapter it rejects when its signal aborts. */
function manual() {
  let finish: (result: Result<Row>) => void = () => undefined
  let report: (row: Row) => void = () => undefined
  const run = vi.fn<Run>((_request, signal, onRow) => new Promise((resolve, reject) => {
    finish = resolve
    report = onRow
    signal.addEventListener("abort", () => reject(signal.reason))
  }))
  return { run, finish: (result: Result<Row>) => finish(result), report: (row: Row) => report(row) }
}

function setupWith(handlers: Partial<Record<SetupAction, Run>>, tool: Tool = "codex", takeBack?: SetupTool["takeBack"]) {
  const events: RowEvent[] = []
  const failures: unknown[] = []
  const run: Run = (request, signal, report) => {
    const handler = handlers[request.action]
    if (!handler) throw new Error(`No ${request.action} in this test`)
    return handler(request, signal, report)
  }
  const setup = new Setup({
    device: "pc",
    tools: [{ tool, supported: [...Object.keys(handlers) as SetupAction[], "cancel"], run, ...(takeBack && { takeBack }) }],
    publish: event => events.push(event),
    log: { failure: entry => failures.push(entry) },
  })
  return { setup, events, failures, last: () => events.at(-1) }
}

const request = (action: SetupAction, operationId: string = action): SetupRequest => ({ profile, tool: "codex", operationId, action })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test("repeating a running step keeps one operation and one result", async () => {
  const install = manual()
  const { setup, events } = setupWith({ install: install.run })
  const first = setup.run(request("install", "1"))
  const second = setup.run(request("install", "2"))
  install.finish({ ok: true, value: installed })
  expect(await first).toEqual({ ok: true, value: installed })
  expect(await second).toEqual({ ok: true, value: installed })
  expect(install.run).toHaveBeenCalledOnce()
  expect(events.map(({ operationId, row }) => [operationId, row.status])).toEqual([["1", "working"], ["1", "installed"]])
})

test("checking during an installation shows the installation instead of starting a second reading", async () => {
  const install = manual()
  const probe = vi.fn<Run>()
  const { setup } = setupWith({ install: install.run, probe })
  const running = setup.run(request("install"))
  expect(await setup.run(request("probe"))).toMatchObject({ ok: true, value: { status: "working" } })
  expect(probe).not.toHaveBeenCalled()
  install.finish({ ok: true, value: installed })
  await running
})

test("what a session start found replaces the row, unless a step is still running", async () => {
  const signIn = manual()
  const { setup, events, last } = setupWith({ signIn: signIn.run })
  setup.observe(profile, installed)
  expect(last()).toMatchObject({ action: "probe", row: installed, supported: ["signIn", "cancel"] })
  expect(setup.replay()).toEqual([last()])

  const running = setup.run(request("signIn"))
  setup.observe(profile, missing)
  expect(events.map(({ row }) => row.status)).toEqual(["installed", "working"])
  signIn.finish({ ok: true, value: installed })
  await running
})

test("only a step that changes something counts as work that leaving would cancel", async () => {
  const [install, probe] = [manual(), manual()]
  const { setup } = setupWith({ install: install.run, probe: probe.run })
  const checking = setup.run(request("probe"))
  expect(setup.steps).toEqual([])
  probe.finish({ ok: true, value: missing })
  await checking
  const running = setup.run(request("install"))
  expect(setup.steps).toEqual([{ tool: "codex", action: "install" }])
  install.finish({ ok: true, value: installed })
  await running
  expect(setup.steps).toEqual([])
})

test("another step for the same tool waits for the running one", async () => {
  const install = manual()
  const { setup } = setupWith({ install: install.run, signIn: vi.fn<Run>() })
  const running = setup.run(request("install"))
  expect(await setup.run(request("signIn"))).toMatchObject({ ok: false, error: { code: "invalid", recovery: "retry" } })
  install.finish({ ok: true, value: installed })
  await running
})

test("a step that arrives during a check runs after it, and only once", async () => {
  const [probe, check] = [manual(), manual()]
  const { setup, events } = setupWith({ probe: probe.run, test: check.run })
  const checking = setup.run(request("probe"))
  const pressed = [setup.run(request("test", "1")), setup.run(request("test", "2"))]
  expect(check.run).not.toHaveBeenCalled()
  probe.finish({ ok: true, value: installed })
  await checking
  await vi.advanceTimersByTimeAsync(0)
  check.finish({ ok: true, value: { ...installed, status: "ready" } })
  for (const result of await Promise.all(pressed)) expect(result).toMatchObject({ ok: true, value: { status: "ready" } })
  expect(check.run).toHaveBeenCalledOnce()
  expect(events.map(({ action, row }) => [action, row.status])).toEqual([["probe", "checking"], ["probe", "installed"], ["test", "working"], ["test", "ready"]])
})

test("a step that waits for a check doesn't start while Workbench leaves", async () => {
  const signIn = vi.fn<Run>()
  const { setup } = setupWith({ probe: manual().run, signIn })
  const checking = setup.run(request("probe"))
  const pressed = setup.run(request("signIn"))
  await setup.dispose()
  await checking
  expect(await pressed).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(signIn).not.toHaveBeenCalled()
})

test("cancelling reads the computer again and keeps what was finished", async () => {
  const signIn = manual()
  const { setup, last } = setupWith({ signIn: signIn.run, probe: () => Promise.resolve({ ok: true, value: installed }) })
  const running = setup.run(request("signIn", "1"))
  const cancelled = await setup.run(request("cancel", "1"))
  expect(cancelled).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(await running).toEqual(cancelled)
  expect(last()).toMatchObject({ operationId: "1", row: { status: "cancelled", version: "1.0.0" }, failure: { reason: "Cancelled" } })
})

test("a Cancel that arrives as the step ends takes back what the tool can take back", async () => {
  const takeBack = vi.fn<NonNullable<SetupTool["takeBack"]>>().mockResolvedValue({ ok: false, error: { code: "cancelled", reason: "Cancelled", recovery: "retry" } })
  const { setup, last } = setupWith({
    enable: () => Promise.resolve({ ok: true, value: { ...installed, status: "ready" } }),
    probe: () => Promise.resolve({ ok: true, value: installed }),
  }, "codex", takeBack)
  await setup.run(request("enable", "1"))
  // Somebody else's step, or a check, is never taken back.
  await setup.run(request("cancel", "2"))
  expect(takeBack).not.toHaveBeenCalled()
  const cancelled = await Promise.all([setup.run(request("cancel", "1")), setup.run(request("cancel", "1"))])
  for (const result of cancelled) expect(result).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(takeBack).toHaveBeenCalledOnce()
  expect(last()).toMatchObject({ operationId: "1", action: "enable", row: { status: "cancelled", version: "1.0.0" }, failure: { reason: "Cancelled" } })
})

test("cancelling a step that already ended returns the current row", async () => {
  const { setup } = setupWith({ probe: () => Promise.resolve({ ok: true, value: installed }) })
  await setup.run(request("probe", "1"))
  expect(await setup.run(request("cancel", "1"))).toEqual({ ok: true, value: installed })
})

test("a check that takes too long fails with Retry", async () => {
  const { setup, last } = setupWith({ probe: manual().run })
  const running = setup.run(request("probe"))
  await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS)
  expect(await running).toEqual({ ok: false, error: { code: "timeout", reason: "Check timed out", recovery: "retry" } })
  expect(last()?.row.status).toBe("failed")
})

test("an installation has no deadline", async () => {
  const install = manual()
  const { setup } = setupWith({ install: install.run })
  const running = setup.run(request("install"))
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  install.finish({ ok: true, value: installed })
  expect(await running).toEqual({ ok: true, value: installed })
})

test("progress reported after the end is ignored", async () => {
  const install = manual()
  const { setup, events } = setupWith({ install: install.run, probe: () => Promise.resolve({ ok: true, value: missing }) })
  const running = setup.run(request("install", "1"))
  install.report({ ...missing, status: "working", progress: 0.5 })
  await setup.run(request("cancel", "1"))
  await running
  const count = events.length
  install.report({ ...missing, status: "working", progress: 0.9 })
  expect(events).toHaveLength(count)
})

test("an unsupported step is refused without running anything", async () => {
  const { setup, events } = setupWith({ probe: () => Promise.resolve({ ok: true, value: missing }) })
  expect(await setup.run(request("connect"))).toMatchObject({ ok: false, error: { code: "unsupported" } })
  expect(await setup.run({ ...request("probe"), tool: "treg" })).toMatchObject({ ok: false, error: { code: "unsupported" } })
  expect(events).toEqual([])
})

test("an unexpected error is logged once and shown without its details", async () => {
  const { setup, failures, last } = setupWith({ probe: () => Promise.reject(new Error("secret path")) })
  expect(await setup.run(request("probe"))).toMatchObject({ ok: false, error: { code: "uncertain" } })
  expect(failures).toHaveLength(1)
  expect(JSON.stringify(last())).not.toContain("secret path")
})

test("an agent's row belongs to that agent whichever one is selected", async () => {
  const { setup, last } = setupWith({ probe: () => Promise.resolve({ ok: true, value: installed }) })
  await setup.run(request("probe"))
  expect(last()).toMatchObject({ profile: { agent: "codex" }, row: { tool: "codex" } })
  expect(setup.replay()).toHaveLength(1)
})

test("leaving stops every running step", async () => {
  const install = manual()
  const { setup } = setupWith({ install: install.run, probe: () => Promise.resolve({ ok: true, value: missing }) })
  const running = setup.run(request("install"))
  await setup.dispose()
  expect(await running).toMatchObject({ ok: false, error: { code: "cancelled" } })
})

test("leaving doesn't wait for the check after a cancelled step", async () => {
  const { setup } = setupWith({ signIn: manual().run, probe: manual().run })
  const running = setup.run(request("signIn", "1"))
  const cancelled = setup.run(request("cancel", "1"))
  await vi.advanceTimersByTimeAsync(0)
  await setup.dispose()
  expect(await running).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(await cancelled).toEqual(await running)
})
