import { metricSchema, type Metric, type Row, type Settings } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { MAX_WAITING, Metrics, type Tracking } from "./metrics.ts"

const DEVICE = "8d7f0c3e-5f0e-4a53-9a39-3f2a4f0f6a11"
const SESSION = { id: "0b3a1f7e-7a52-4c39-8a55-1f4c8c0f2b10", profile: { agent: "codex", profileId: "default" } } as const
const ACCOUNT = "f3c5a2f0-2f5d-4d1c-9a6e-0d6c8f5b7a21"
const FRIDAY = "2026-12-18T16:00:00.000Z"
const MONDAY = "2026-12-21T08:00:00.000Z"

const row = (tool: Row["tool"], status: Row["status"]): Row => ({ tool, status, prerequisites: [] })
/** Gives every text a number of its own. */
const texts: string[] = []
const pseudonym = (text: string): string => {
  if (!texts.includes(text)) texts.push(text)
  return String(texts.indexOf(text)).padStart(64, "0")
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

function metricsWith({ send, off = false }: { send?: Tracking["send"], off?: boolean } = {}) {
  const state: { setup: Settings["setup"], now: string } = { setup: "new", now: FRIDAY }
  const events: Metric[] = []
  const failures: unknown[] = []
  const take = vi.fn<Tracking["send"]>(send ?? (event => {
    events.push(event)
    return Promise.resolve("accepted")
  }))
  const metrics = new Metrics({
    tracking: off ? undefined : { send: take },
    deviceId: DEVICE,
    setup: () => state.setup,
    pseudonym,
    now: () => new Date(state.now),
    failed: error => failures.push(error),
  })
  const said = () => events.map(event => event.kind === "step" ? event.stage : event.kind)
  return { metrics, state, events, failures, take, said }
}

test("a new installation reports itself and each stage of setup once, in order", async () => {
  const { metrics, events, said } = metricsWith()
  metrics.opened()
  metrics.observed(row("claude-code", "missing"))
  metrics.observed(row("treg", "ready"))
  metrics.observed(row("codex", "installed"))
  metrics.observed(row("claude-code", "installed"))
  metrics.observed(row("codex", "ready"))
  metrics.observed(row("claude-code", "installed"))
  await settle()
  expect(said()).toEqual(["installed", "opened", "agentInstalled", "agentReady"])
  for (const event of events) expect(metricSchema.parse(event)).toEqual(event)
})

test("another start repeats the same events, and setup is over with the first session", async () => {
  const first = metricsWith()
  const second = metricsWith()
  for (const { metrics } of [first, second]) metrics.opened()
  await settle()
  expect(second.events).toEqual(first.events)

  const deferred = metricsWith()
  deferred.state.setup = "deferred"
  deferred.metrics.opened()
  const finished = metricsWith()
  finished.state.setup = "continued"
  finished.metrics.opened()
  finished.metrics.observed(row("codex", "ready"))
  await settle()
  expect(deferred.said()).toEqual(["opened"])
  expect(finished.said()).toEqual([])
})

test("a member counts as active once a week, and only while an agent runs", async () => {
  const { metrics, state, events, said } = metricsWith()
  metrics.member("mentat", ACCOUNT)
  metrics.worked()
  await settle()
  expect(said()).toEqual([])

  metrics.session(SESSION)
  metrics.worked()
  metrics.member("fuseki", ACCOUNT)
  await settle()
  expect(said()).toEqual(["session", "active", "active"])
  expect(events.slice(1).map(event => event.kind === "active" && event.memberKey)).toEqual([pseudonym(`mentat:${ACCOUNT}`), pseudonym(`fuseki:${ACCOUNT}`)])

  state.now = MONDAY
  metrics.member("fuseki", undefined)
  metrics.worked()
  await settle()
  expect(said()).toEqual(["session", "active", "active", "active"])
  expect(events[3]).toMatchObject({ memberKey: pseudonym(`mentat:${ACCOUNT}`), atUtc: MONDAY })

  metrics.session({ ...SESSION, exitCode: 0 })
  state.now = "2026-12-28T08:00:00.000Z"
  metrics.worked()
  await settle()
  expect(events).toHaveLength(4)
})

test("an account that only the agent uses counts too, as one with the same account on the site", async () => {
  const { metrics, events, said } = metricsWith()
  metrics.used("mentat", ACCOUNT)
  metrics.session(SESSION)
  metrics.used("mentat", ACCOUNT)
  metrics.used("mentat", ACCOUNT)
  metrics.member("mentat", ACCOUNT)
  metrics.used("fuseki", ACCOUNT)
  metrics.session({ ...SESSION, exitCode: 0 })
  metrics.used("mentat", "another account")
  await settle()
  expect(said()).toEqual(["session", "active", "active"])
  expect(events.slice(1).map(event => event.kind === "active" && event.memberKey)).toEqual([pseudonym(`mentat:${ACCOUNT}`), pseudonym(`fuseki:${ACCOUNT}`)])
})

test("the end of an older session leaves the running one active", async () => {
  const { metrics, said } = metricsWith()
  metrics.session({ ...SESSION, id: "9b3a1f7e-7a52-4c39-8a55-1f4c8c0f2b10" })
  metrics.session(SESSION)
  metrics.session({ ...SESSION, id: "9b3a1f7e-7a52-4c39-8a55-1f4c8c0f2b10", exitCode: 0 })
  metrics.member("mentat", ACCOUNT)
  await settle()
  expect(said()).toEqual(["session", "session", "active"])
})

test("the shown event names the same run and write as the saved one, and repeats count once", async () => {
  const { metrics, events } = metricsWith()
  for (const operationId of ["rename", "describe", "rename"]) metrics.saved({ runId: "segments", operationId })
  metrics.shown({ runId: "segments", operationId: "describe" })
  metrics.shown({ runId: "segments", operationId: "describe" })
  await settle()
  expect(events.map(({ kind }) => kind)).toEqual(["saved", "saved", "shown"])
  expect(new Set(events.map(event => "runId" in event && event.runId)).size).toBe(1)
  expect(events[2]?.eventId.slice("shown".length)).toBe(events[1]?.eventId.slice("saved".length))
})

test("no identifier leaves as it is", async () => {
  const { metrics, events } = metricsWith()
  metrics.opened()
  metrics.member("mentat", ACCOUNT)
  metrics.session(SESSION)
  metrics.saved({ runId: "run of agent@example.test", operationId: "Rename Big spenders" })
  await settle()
  expect(events.length).toBeGreaterThan(4)
  const sent = JSON.stringify(events)
  for (const secret of [DEVICE, ACCOUNT, SESSION.id, "example", "spenders", "mentat", "codex"]) expect(sent).not.toContain(secret)
})

test("nothing happens without a destination", async () => {
  const { metrics, take, failures } = metricsWith({ off: true })
  metrics.opened()
  metrics.member("mentat", ACCOUNT)
  metrics.session(SESSION)
  metrics.saved({ runId: "run", operationId: "operation" })
  await settle()
  expect(take).not.toHaveBeenCalled()
  expect(failures).toEqual([])
})

test("events wait for a destination that doesn't answer, in order and within a limit", async () => {
  const events: Metric[] = []
  let down = true
  const { metrics, failures } = metricsWith({ send: event => {
    if (down) return Promise.reject(new Error("down"))
    events.push(event)
    return Promise.resolve("accepted")
  } })
  metrics.opened()
  await settle()
  expect(failures).toHaveLength(1)

  down = false
  metrics.observed(row("codex", "ready"))
  await settle()
  expect(events.map(event => event.kind === "step" ? event.stage : event.kind)).toEqual(["installed", "opened", "agentReady"])

  down = true
  for (let operation = 0; operation < MAX_WAITING + 5; operation += 1) metrics.saved({ runId: "run", operationId: String(operation) })
  await settle()
  down = false
  metrics.shown({ runId: "run", operationId: "0" })
  await settle()
  expect(events).toHaveLength(3 + MAX_WAITING)
  expect(events.at(-1)?.kind).toBe("shown")
})

test("a refused event is named once and holds nothing back", async () => {
  const { metrics, take, failures } = metricsWith({ send: event => Promise.resolve(event.kind === "installed" ? "refused" : "accepted") })
  metrics.opened()
  await settle()
  expect(take).toHaveBeenCalledTimes(2)
  expect(failures).toEqual([expect.objectContaining({ name: "EventRefused" })])
})

test("leaving stops the event on its way without a complaint", async () => {
  const { metrics, failures } = metricsWith({ send: (_event, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason))
  }) })
  metrics.opened()
  metrics.dispose()
  await settle()
  expect(failures).toEqual([])
})
