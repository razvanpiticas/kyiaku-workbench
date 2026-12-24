import type { Agent, DeviceEvent, RestartEffect, Session, SetupAction, Tool } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { Restart } from "./restart.ts"

const SHELL = { id: "5d0f5a3c-5f0e-4a53-9a39-3f2a4f0f6a11", shell: { id: "bash", label: "bash", connects: true }, folder: "/work" }
const SESSION: Session = { ...SHELL, agent: { tool: "claude-code", run: "7d0f5a3c-5f0e-4a53-9a39-3f2a4f0f6a11" } }
/** A window in which nothing happens until the test changes it. */
function workbench() {
  const now = {
    sessions: [] as Session[],
    starting: [] as Agent[],
    updating: [] as Agent[],
    saved: 0,
    running: [] as readonly string[],
    isDownloading: false,
    exports: [] as string[],
    steps: [] as { tool: Tool, action: SetupAction }[],
    state: { type: "device", action: "status", working: false, reading: false, unread: [] } as DeviceEvent,
  }
  const leave = vi.fn()
  return { now, leave, restart: new Restart({ sessions: {
    get state() { return { sessions: now.sessions } }, get starting() { return now.starting }, get updating() { return now.updating },
  }, reveals: now, setup: now, presence: now, routines: now, videoTools: now, exports: { underWay: () => now.exports }, restart: leave }) }
}

test("a restart that ends nothing begins at once, and only once", () => {
  const { now, leave, restart } = workbench()
  // An ended session and a running check lose nothing.
  now.sessions = [{ ...SHELL, exitCode: 1 }]
  now.state = { ...now.state, working: true }
  expect(restart.request([])).toEqual([])
  expect(restart.request([])).toEqual([])
  expect(leave).toHaveBeenCalledOnce()
})

test("whatever a restart would end is named first, and the member accepts exactly that", () => {
  const { now, leave, restart } = workbench()
  now.sessions = [SESSION, { ...SHELL, id: "22222222-5f0e-4a53-9a39-3f2a4f0f6a11" }]
  now.starting = ["codex"]
  now.saved = 2
  now.running = ["Nightly linker", "Heartbeat"]
  now.updating = ["claude-code"]
  now.isDownloading = true
  now.exports = ["My video"]
  now.steps = [{ tool: "codex", action: "install" }]
  now.state = { ...now.state, action: "enable", working: true }
  const effects = restart.request([])
  expect(effects).toEqual([
    { kind: "session", id: SESSION.id, folder: "/work", name: "Claude Code", agent: "claude-code" },
    { kind: "session", id: "22222222-5f0e-4a53-9a39-3f2a4f0f6a11", folder: "/work", name: "bash" },
    { kind: "starting", agent: "codex" },
    { kind: "routine", name: "Nightly linker" },
    { kind: "routine", name: "Heartbeat" },
    { kind: "changes", count: 2 },
    { kind: "agentUpdate", agent: "claude-code" },
    { kind: "videoTools" },
    { kind: "export", name: "My video" },
    { kind: "step", tool: "codex", action: "install" },
    { kind: "step", tool: "background-routines", action: "enable" },
  ] satisfies RestartEffect[])

  // Another session in the place of the one that was named isn't accepted with the rest.
  now.sessions = [{ ...SESSION, id: "11111111-5f0e-4a53-9a39-3f2a4f0f6a11" }]
  expect(restart.request(effects)).not.toEqual([])
  expect(leave).not.toHaveBeenCalled()

  // Nor one more change in the list that goes away.
  now.sessions = [SESSION]
  now.saved = 3
  expect(restart.request(effects)).toContainEqual({ kind: "changes", count: 3 })
  now.saved = 2

  // What ended by itself in the meantime asks nothing again.
  now.sessions = []
  expect(restart.request(effects)).toEqual([])
  expect(leave).toHaveBeenCalledOnce()
})

test("an agent whose start is still checked is named, and its session asks again", () => {
  const { now, leave, restart } = workbench()
  now.starting = ["codex"]
  const effects = restart.request([])
  expect(effects).toEqual([{ kind: "starting", agent: "codex" }])
  expect(leave).not.toHaveBeenCalled()

  // The member accepted the end of a start, not of the session that came out of it.
  now.starting = []
  now.sessions = [{ ...SHELL, agent: { tool: "codex", run: "7d0f5a3c-5f0e-4a53-9a39-3f2a4f0f6a11" } }]
  expect(restart.request(effects)).toEqual([{ kind: "session", id: SESSION.id, folder: "/work", name: "Codex", agent: "codex" }])
  expect(leave).not.toHaveBeenCalled()

  // Another agent isn't the one that was named either.
  now.sessions = []
  now.starting = ["claude-code"]
  expect(restart.request(effects)).toEqual([{ kind: "starting", agent: "claude-code" }])
  now.starting = ["codex"]
  expect(restart.request(effects)).toEqual([])
  expect(leave).toHaveBeenCalledOnce()
})
