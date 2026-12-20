import type { Agent, Approval, DeviceEvent, RestartEffect, Session, SetupAction, Tool } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { Restart } from "./restart.ts"

const SESSION: Session = { id: "5d0f5a3c-5f0e-4a53-9a39-3f2a4f0f6a11", profile: { agent: "claude-code", profileId: "default" } }
const QUESTION: Approval = {
  id: "8d7f0c3e-5f0e-4a53-9a39-3f2a4f0f6a11", state: "waiting", product: "Fuseki", project: "Workbench", account: "member", title: "Old item", code: "KWB-9",
  consequence: "It can't be undone.", changedAtUtc: "2026-12-20T00:00:00Z",
}

/** A window in which nothing happens until the test changes it. */
function workbench() {
  const now = {
    latest: undefined as Session | undefined,
    starting: undefined as Agent | undefined,
    updating: [] as Agent[],
    saved: 0,
    current: undefined as Approval | undefined,
    steps: [] as { tool: Tool, action: SetupAction }[],
    state: { type: "device", action: "status", working: false, reading: false, unread: [] } as DeviceEvent,
  }
  const leave = vi.fn()
  return { now, leave, restart: new Restart({ session: now, reveals: now, approval: now, setup: now, presence: now, restart: leave }) }
}

test("a restart that ends nothing begins at once, and only once", () => {
  const { now, leave, restart } = workbench()
  // An ended session, a decided delete and a running check lose nothing.
  now.latest = { ...SESSION, exitCode: 0 }
  now.current = { ...QUESTION, state: "deleted" }
  now.state = { ...now.state, working: true }
  expect(restart.request([])).toEqual([])
  expect(restart.request([])).toEqual([])
  expect(leave).toHaveBeenCalledOnce()
})

test("whatever a restart would end is named first, and the member accepts exactly that", () => {
  const { now, leave, restart } = workbench()
  now.latest = SESSION
  now.starting = "codex"
  now.saved = 2
  now.updating = ["claude-code"]
  now.steps = [{ tool: "codex", action: "install" }]
  now.state = { ...now.state, action: "enable", working: true }
  const effects = restart.request([])
  expect(effects).toEqual([
    { kind: "session", id: SESSION.id, agent: "claude-code" },
    { kind: "starting", agent: "codex" },
    { kind: "changes", count: 2 },
    { kind: "agentUpdate", agent: "claude-code" },
    { kind: "step", tool: "codex", action: "install" },
    { kind: "step", tool: "background-routines", action: "enable" },
  ] satisfies RestartEffect[])

  // A question that came after the member looked isn't accepted with the rest.
  now.current = QUESTION
  const more = restart.request(effects)
  expect(more).toContainEqual({ kind: "question", id: QUESTION.id, code: "KWB-9" })
  expect(leave).not.toHaveBeenCalled()
  // Neither is another session in the place of the one that was named.
  now.latest = { ...SESSION, id: "11111111-5f0e-4a53-9a39-3f2a4f0f6a11" }
  expect(restart.request(more)).not.toEqual([])
  expect(leave).not.toHaveBeenCalled()

  // Nor one more change in the list that goes away.
  now.latest = SESSION
  now.saved = 3
  expect(restart.request(more)).toContainEqual({ kind: "changes", count: 3 })
  now.saved = 2

  // What ended by itself in the meantime asks nothing again.
  now.latest = undefined
  expect(restart.request(more)).toEqual([])
  expect(leave).toHaveBeenCalledOnce()
})

test("an agent whose start is still checked is named, and its session asks again", () => {
  const { now, leave, restart } = workbench()
  now.starting = "codex"
  const effects = restart.request([])
  expect(effects).toEqual([{ kind: "starting", agent: "codex" }])
  expect(leave).not.toHaveBeenCalled()

  // The member accepted the end of a start, not of the session that came out of it.
  now.starting = undefined
  now.latest = { ...SESSION, profile: { agent: "codex", profileId: "default" } }
  expect(restart.request(effects)).toEqual([{ kind: "session", id: SESSION.id, agent: "codex" }])
  expect(leave).not.toHaveBeenCalled()

  // Another agent isn't the one that was named either.
  now.latest = undefined
  now.starting = "claude-code"
  expect(restart.request(effects)).toEqual([{ kind: "starting", agent: "claude-code" }])
  now.starting = "codex"
  expect(restart.request(effects)).toEqual([])
  expect(leave).toHaveBeenCalledOnce()
})

test.each(["verifying", "reconciling"] as const)("an approved delete that is %s is never left, accepted or not", state => {
  const { now, leave, restart } = workbench()
  now.current = { ...QUESTION, state }
  const effects = restart.request([])
  expect(effects).toEqual([{ kind: "deleting", id: QUESTION.id, code: "KWB-9" }])
  expect(restart.request(effects)).toEqual(effects)
  expect(leave).not.toHaveBeenCalled()
  now.current = { ...QUESTION, state: "deleted" }
  expect(restart.request([])).toEqual([])
  expect(leave).toHaveBeenCalledOnce()
})
