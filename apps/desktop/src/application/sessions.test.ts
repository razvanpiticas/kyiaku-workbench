import type { Agent, Failure, Profile, Result, Row, SessionLink, Settings, Shell, TypedAgent } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { Sessions, type JoinedAgent, type SessionAgent, type SessionsState, type TabDoors } from "./sessions.ts"
import { PROBE_TIMEOUT_MS } from "./setup.ts"
import type { TerminalCommand } from "./terminals.ts"

const signedOut: Failure = { code: "denied", reason: "signed out", recovery: "signIn" }
const BASH: Shell = { id: "bash", label: "bash", connects: true }
const WSL: Shell = { id: "wsl:Ubuntu", label: "Ubuntu (WSL)", connects: false }
const LINK: SessionLink = { file: "workbench", folder: "/link", doors: [] }
const ready: SessionAgent["ready"] = () => Promise.resolve({ ok: true, value: undefined })
/** A check that ends only when its signal does. */
const endless: SessionAgent["ready"] = signal => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(signal.reason)) })
const connects: SessionAgent["join"] = async (_typed, openLink) => {
  const link = await openLink()
  return link.ok ? { file: "agent", connection: { args: ["--session"] } } : { file: "agent", problem: link.error.reason }
}

function consoleWith(checks: Partial<Record<Agent, SessionAgent["ready"]>> = { "claude-code": ready, codex: ready }) {
  const settings: { folders: string[], shell?: string } = { folders: [] }
  let state: SessionsState = { sessions: [] }
  const order: string[] = []
  const doors = new Map<string, Parameters<TabDoors["open"]>[1]>()
  const exits = new Map<string, (code: number) => void>()
  const gone = new Map<number, () => void>()
  const missing = new Set<string>()
  const links = { open: 0, closed: 0 }
  const join = vi.fn(connects)
  const update = vi.fn<SessionAgent["update"]>().mockResolvedValue()
  const opened = vi.fn((tab: { folder: string, shell?: string, profile?: Profile }): Promise<Result<Settings>> => {
    settings.folders = [tab.folder, ...settings.folders]
    if (tab.shell !== undefined) settings.shell = tab.shell
    return Promise.resolve({ ok: true, value: { schema: 1, deviceId: "", setup: "continued", textSize: "standard", enabled: false, products: [], folders: [] } })
  })
  const command = vi.fn((shell: Shell, { folder }: { folder: string, agent: Agent | undefined }): TerminalCommand => ({ file: shell.id, args: [], env: {}, cwd: folder }))
  const failed = vi.fn()
  const observed = vi.fn()
  const sessions = new Sessions({
    agents: Object.entries(checks).map(([tool, check]) => ({ tool: tool as Agent, ready: check, join, update })),
    shells: { all: [BASH, WSL], command },
    doors: { open: (id, answer) => {
      doors.set(id, answer)
      return Promise.resolve({ variables: {}, close: () => {
        doors.delete(id)
        return Promise.resolve()
      } })
    } },
    tools: { open: () => {
      links.open += 1
      return Promise.resolve({ link: LINK, close: () => {
        links.closed += 1
        return Promise.resolve()
      } })
    } },
    terminals: { run: (id, _command, signal) => new Promise((resolve, reject) => {
      exits.set(id, resolve)
      signal.addEventListener("abort", () => reject(signal.reason))
    }) },
    processes: {
      gone: (pid, signal) => new Promise(resolve => {
        gone.set(pid, resolve)
        signal.addEventListener("abort", () => resolve())
      }),
      end: pid => order.push(`end ${pid}`),
    },
    preferences: { current: settings, opened },
    start: "/home",
    isFolder: folder => Promise.resolve(!missing.has(folder)),
    listener: {
      publish: next => { state = next },
      began: () => order.push("began"),
      stopped: () => order.push("stopped"),
      closed: () => order.push("closed"),
      observed, failed,
    },
  })
  /** Somebody types an agent in a tab. */
  const type = (id: string, pid: number, agent: Agent = "claude-code"): Promise<JoinedAgent | undefined> => {
    const typed: TypedAgent = { agent, pid, folder: "/work", args: [], env: {} }
    return doors.get(id)?.(typed, new AbortController().signal) ?? Promise.reject(new Error("The tab has no door"))
  }
  const open = async (...args: Parameters<Sessions["open"]>) => {
    const result = await sessions.open(...args)
    if (!result.ok) throw new Error(result.error.reason)
    return result.value.id
  }
  return {
    sessions, settings, order, links, join, update, opened, command, failed, observed, missing, open, type,
    now: () => state, exit: (id: string, code: number) => exits.get(id)?.(code), leave: (pid: number) => gone.get(pid)?.(),
  }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

test("a tab without a folder starts in Workbench's own folder, or in the last folder still there when that one is gone, and comes to the front", async () => {
  const { open, now, command, settings, missing } = consoleWith()
  settings.folders = ["/gone", "/kept"]
  const first = await open({})
  await vi.waitFor(() => expect(command).toHaveBeenLastCalledWith(BASH, { folder: "/home", variables: {}, agent: undefined }))
  missing.add("/home")
  missing.add("/gone")
  const second = await open({ agent: "codex" })
  await vi.waitFor(() => expect(command).toHaveBeenLastCalledWith(BASH, { folder: "/kept", variables: {}, agent: "codex" }))
  expect(now()).toEqual({ active: second, sessions: [{ id: first, shell: BASH, folder: "/home" }, { id: second, shell: BASH, folder: "/kept" }] })
})

test("a folder that is gone and a shell that isn't there open nothing", async () => {
  const { sessions, missing, now } = consoleWith()
  missing.add("/gone")
  expect(await sessions.open({ folder: "/gone" })).toMatchObject({ ok: false, error: { reason: "That folder isn’t there any more." } })
  expect(await sessions.open({ shell: "nushell" })).toMatchObject({ ok: false, error: { reason: "That shell isn’t on this computer." } })
  expect(now().sessions).toEqual([])
})

test("the shell that was chosen last opens the next tab, but an agent never starts where it can't be connected", async () => {
  const { open, now } = consoleWith()
  await open({ shell: WSL.id })
  await open({})
  await open({ agent: "codex" })
  expect(now().sessions.map(({ shell }) => shell)).toEqual([WSL, WSL, BASH])
})

test("an agent that isn't ready opens no tab, changes no setting, and what the check found is passed on", async () => {
  const row: Row = { tool: "codex", status: "installed", prerequisites: [] }
  const { sessions, now, opened, observed } = consoleWith({ codex: (_signal, report) => {
    report(row)
    return Promise.resolve({ ok: false, error: signedOut })
  } })
  expect(await sessions.open({ agent: "codex" })).toEqual({ ok: false, error: signedOut })
  expect([now().sessions, opened.mock.calls]).toEqual([[], []])
  expect(observed).toHaveBeenCalledExactlyOnceWith({ agent: "codex", profileId: "default" }, row)
})

test("an agent that was typed works in its tab, in its own folder, until its process ended, and the shell goes on", async () => {
  const { open, type, now, leave, links, order, settings, update } = consoleWith()
  const id = await open({})
  expect(await type(id, 7)).toEqual({ file: "agent", connection: { args: ["--session"] } })
  expect(now().sessions).toEqual([{ id, shell: BASH, folder: "/work", agent: { tool: "claude-code", run: expect.any(String) } }])
  expect(settings.folders[0]).toBe("/work")
  expect(update).toHaveBeenCalledOnce()
  leave(7)
  await vi.waitFor(() => expect(now().sessions).toEqual([{ id, shell: BASH, folder: "/work" }]))
  expect(links).toEqual({ open: 1, closed: 1 })
  expect(order).toEqual(["began", "stopped"])
  // The next one is another run.
  await type(id, 8, "codex")
  expect(now().sessions[0]?.agent?.tool).toBe("codex")
})

test("a second agent in the same tab isn't connected, and leaves the first one alone", async () => {
  const { open, type, now, links } = consoleWith()
  const id = await open({})
  await type(id, 7)
  expect(await type(id, 8, "codex")).toEqual({ file: "agent", problem: "Another agent already works in this tab." })
  expect(now().sessions[0]?.agent?.tool).toBe("claude-code")
  expect(links).toEqual({ open: 1, closed: 0 })
})

test("a command that opens no session, one that can't be connected and one that fails leave no way in, and the tab stays free", async () => {
  const { open, type, join, links, now, failed } = consoleWith()
  const id = await open({})
  join.mockResolvedValueOnce({ file: "agent" })
  expect(await type(id, 1)).toEqual({ file: "agent" })
  join.mockImplementationOnce(async (_typed, openLink) => {
    await openLink()
    return { file: "agent", problem: "unreadable" }
  })
  expect(await type(id, 2)).toEqual({ file: "agent", problem: "unreadable" })
  join.mockImplementationOnce(async (_typed, openLink) => {
    await openLink()
    throw new Error("secret path")
  })
  await expect(type(id, 3)).rejects.toThrow()
  expect(failed).toHaveBeenCalledExactlyOnceWith({ agent: "claude-code", step: "connect", error: expect.any(Error) })
  expect(links).toEqual({ open: 2, closed: 2 })
  expect(now().sessions[0]).not.toHaveProperty("agent")
  expect(await type(id, 4)).toHaveProperty("connection")
})

test("closing a tab ends only that one, its agent and its tools, and the next one comes to the front", async () => {
  const { sessions, open, type, now, links, order } = consoleWith()
  const [first, second, third] = [await open({}), await open({}), await open({})]
  await type(second, 7)
  sessions.select(second)
  await sessions.close(second)
  expect(now()).toMatchObject({ active: third, sessions: [{ id: first }, { id: third }] })
  expect(links).toEqual({ open: 1, closed: 1 })
  expect(order).toEqual(["began", "stopped", "end 7", "closed"])
  await sessions.close(third)
  expect(now()).toMatchObject({ active: first })
  await sessions.close(first)
  expect(now()).toEqual({ sessions: [] })
})

test("a shell that the member leaves takes its tab along, and one that fails stays readable until it is closed", async () => {
  const { sessions, open, exit, now } = consoleWith()
  const [first, second] = [await open({}), await open({})]
  await vi.waitFor(() => {
    exit(first, 0)
    expect(now().sessions).toHaveLength(1)
  })
  exit(second, 3)
  await vi.waitFor(() => expect(now().sessions).toEqual([{ id: second, shell: BASH, folder: "/home", exitCode: 3 }]))
  await sessions.close(second)
  expect(now().sessions).toEqual([])
})

test("starts can be given up while the agents are checked, and open tabs stay", async () => {
  const { sessions, open, now, failed } = consoleWith({ "claude-code": ready, codex: endless })
  const id = await open({ agent: "claude-code" })
  const starts = [sessions.open({ agent: "codex" }), sessions.open({ agent: "codex" })]
  await vi.waitFor(() => expect(sessions.starting).toEqual(["codex", "codex"]))
  const given = sessions.cancelStart()
  expect(sessions.starting).toEqual([])
  await given
  for (const start of starts) expect(await start).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(now().sessions.map(session => session.id)).toEqual([id])
  expect(failed).not.toHaveBeenCalled()
})

test("an agent needs its choice saved, and a shell opens on a full disk too", async () => {
  const { sessions, opened, now } = consoleWith()
  const refusal: Failure = { code: "denied", reason: "disk full", recovery: "retry" }
  opened.mockResolvedValue({ ok: false, error: refusal })
  expect(await sessions.open({ agent: "codex" })).toEqual({ ok: false, error: refusal })
  expect(await sessions.open({})).toMatchObject({ ok: true })
  expect(now().sessions).toHaveLength(1)
})

test("a check that never answers ends with Retry, and an unexpected error is logged without its details", async () => {
  // AbortSignal.timeout runs on the real clock, so the test hands out one that already ended.
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort())
  const silent = consoleWith({ codex: signal => Promise.reject(signal.reason) })
  expect(await silent.sessions.open({ agent: "codex" })).toMatchObject({ ok: false, error: { code: "timeout", recovery: "retry" } })
  expect(timeout).toHaveBeenCalledWith(PROBE_TIMEOUT_MS)
  timeout.mockRestore()
  const { sessions, failed } = consoleWith({ codex: () => Promise.reject(new Error("secret path")) })
  const result = await sessions.open({ agent: "codex" })
  expect(result).toMatchObject({ ok: false, error: { code: "uncertain" } })
  expect(JSON.stringify(result)).not.toContain("secret")
  expect(failed).toHaveBeenCalledOnce()
})

test("an agent counts as updating from the moment its program is replaced, also after its tab closed", async () => {
  const { sessions, open, type, update } = consoleWith()
  const replaced = Promise.withResolvers<undefined>()
  let begin: () => void = () => undefined
  update.mockImplementationOnce((_signal, began) => {
    begin = began
    return replaced.promise
  })
  const id = await open({})
  await type(id, 7)
  expect(sessions.updating).toEqual([])
  begin()
  await sessions.close(id)
  expect(sessions.updating).toEqual(["claude-code"])
  replaced.resolve(undefined)
  await vi.waitFor(() => expect(sessions.updating).toEqual([]))
})

test("leaving closes every tab with its agent, and nothing starts afterwards", async () => {
  const { sessions, open, type, links } = consoleWith()
  const ids = [await open({}), await open({}), await open({})]
  for (const [index, id] of ids.entries()) await type(id, index + 1)
  await sessions.dispose()
  expect(links).toEqual({ open: 3, closed: 3 })
  expect(await sessions.open({ agent: "codex" })).toMatchObject({ ok: false, error: { code: "cancelled" } })
})
