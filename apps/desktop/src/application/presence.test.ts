import type { DeviceEvent, HelperRequest, Result, Routine, Settings } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { CONTACT_INTERVAL_MS, Presence, START_TIMEOUT_MS, type HelperAnswer, type RoutineSource } from "./presence.ts"

const START = new Date("2026-12-19T10:00:00.000Z")
const ID = "8d7f0c3e-5f0e-4a53-9a39-3f2a4f0f6a11"

/** A computer whose startup entry, helper and settings file are plain values. */
function computer(options: { routines?: RoutineSource[] } = {}) {
  const pc = {
    done: [] as string[],
    entry: false,
    running: false,
    silent: false,
    /** The running helper's version, and the one the startup entry starts. */
    version: "0.1.0",
    installed: "0.1.0",
    checkedIn: undefined as Date | undefined,
    settings: { schema: 1, deviceId: ID, setup: "deferred", textSize: "standard", enabled: false } as Settings,
    breaks: new Set<"register" | "start" | "remove" | "close" | "save" | "answer">(),
    events: [] as DeviceEvent[],
    failures: [] as unknown[],
    /** Runs while the consent is saved, and while the entry is looked up. */
    during: (_step: "allow" | "read"): void => undefined,
  }
  const step = (name: "register" | "start" | "remove" | "close", effect: () => void) => async () => {
    pc.done.push(name)
    await Promise.resolve()
    if (pc.breaks.has(name)) throw new Error(`no ${name}`)
    effect()
  }
  const presence = new Presence({
    name: "pc",
    version: "0.1.0",
    routines: options.routines ?? [],
    now: () => new Date(),
    publish: event => pc.events.push(event),
    failed: (_action, error) => pc.failures.push(error),
    consent: {
      get current() { return pc.settings },
      allowBackground: (enabled, lastSeenUtc): Promise<Result<Settings>> => {
        if (pc.breaks.has("save")) return Promise.resolve({ ok: false, error: { code: "denied", reason: "not saved", recovery: "retry" } })
        pc.done.push(enabled ? "allow" : "withdraw")
        if (enabled) pc.during("allow")
        pc.settings = { ...pc.settings, enabled, ...(lastSeenUtc !== undefined && { lastSeenUtc }) }
        return Promise.resolve({ ok: true, value: pc.settings })
      },
    },
    registration: {
      isRegistered: () => {
        pc.during("read")
        return Promise.resolve(pc.entry)
      },
      register: step("register", () => { pc.entry = true }),
      start: step("start", () => {
        pc.running = !pc.breaks.has("answer")
        pc.version = pc.installed
      }),
      remove: step("remove", () => { pc.entry = false }),
    },
    link: {
      open: () => Promise.resolve(),
      ask: (request: HelperRequest): Promise<HelperAnswer> => {
        if (request === "stop") pc.done.push("stop")
        if (!pc.running) return Promise.resolve({ contact: "absent" })
        if (pc.silent) return Promise.resolve({ contact: "silent" })
        pc.checkedIn = new Date()
        if (request === "stop") pc.running = false
        return Promise.resolve({ contact: "answered", status: { id: ID, protocol: 1, version: pc.version, lastSeenUtc: pc.checkedIn.toISOString() } })
      },
      lastCheckIn: () => Promise.resolve(pc.checkedIn),
      end: () => {
        pc.done.push("end")
        pc.running = false
        return Promise.resolve()
      },
      close: step("close", () => { pc.checkedIn = undefined }),
    },
  })
  return { pc, presence, last: () => pc.events.at(-1) }
}

beforeEach(() => vi.useFakeTimers({ now: START }))
afterEach(() => vi.useRealTimers())

test("consent is saved only after the entry exists and the helper answered", async () => {
  const { pc, presence, last } = computer()
  const result = await presence.enable()
  expect(pc.done).toEqual(["register", "start", "allow"])
  expect(result).toEqual({ ok: true, value: {
    id: ID, name: "pc", protocol: 1, version: "0.1.0", enabled: true, available: true, lastSeenUtc: START.toISOString(), routines: [],
  } })
  expect(pc.events.map(({ action, working }) => [action, working])).toEqual([["enable", true], ["enable", false]])
  expect(last()).toMatchObject({ device: { enabled: true } })
  expect(last()?.failure).toBeUndefined()
})

test.each([
  ["register", "The helper couldn’t be added to this computer’s startup."],
  ["start", "The helper couldn’t be added to this computer’s startup."],
  ["save", "not saved"],
] as const)("a failed %s takes everything back", async (broken, reason) => {
  const { pc, presence, last } = computer()
  pc.breaks.add(broken)
  expect(await presence.enable()).toMatchObject({ ok: false, error: { reason, recovery: "retry" } })
  expect(pc).toMatchObject({ entry: false, running: false, settings: { enabled: false } })
  expect(last()).toMatchObject({ action: "enable", working: false, device: { enabled: false, available: false }, failure: { reason } })

  pc.breaks.clear()
  expect(await presence.enable()).toMatchObject({ ok: true })
  expect(last()?.failure).toBeUndefined()
})

test("a check that nobody asked for leaves a failed change explained, and the member's own one clears it", async () => {
  const { pc, presence, last } = computer()
  pc.breaks.add("start")
  await presence.enable()
  const explained = last()
  expect(explained).toMatchObject({ action: "enable", failure: { recovery: "retry" } })
  // Settings looks at the helper once its slow check of the program is done.
  pc.events.length = 0
  expect(await presence.refresh()).toMatchObject({ ok: true, value: { enabled: false } })
  expect(pc.events).toHaveLength(2)
  for (const event of pc.events) expect(event).toEqual(explained)
  expect(await presence.run("status")).toMatchObject({ ok: true })
  expect(last()).toMatchObject({ action: "status", working: false })
  expect(last()?.failure).toBeUndefined()
})

test("a helper that never answers is taken back when its time is up", async () => {
  const { pc, presence } = computer()
  pc.breaks.add("answer")
  const result = presence.enable()
  await vi.advanceTimersByTimeAsync(START_TIMEOUT_MS - 1000)
  expect(pc.entry).toBe(true)
  await vi.advanceTimersByTimeAsync(2000)
  expect(await result).toMatchObject({ ok: false, error: { code: "timeout", reason: "The helper didn’t answer." } })
  expect(pc).toMatchObject({ entry: false, settings: { enabled: false } })
})

test("leaving during a start takes it back first", async () => {
  const { pc, presence } = computer()
  pc.breaks.add("answer")
  const result = presence.enable()
  await vi.advanceTimersByTimeAsync(1000)
  const left = presence.dispose()
  await vi.advanceTimersByTimeAsync(1000)
  await left
  expect(await result).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(pc).toMatchObject({ entry: false, settings: { enabled: false } })
})

test.each(["allow", "read"] as const)("a Cancel while the last step of a start runs (%s) takes it back", async last => {
  const { pc, presence } = computer()
  const cancelled = new AbortController()
  pc.during = step => { if (step === last && pc.entry) cancelled.abort() }
  expect(await presence.enable(cancelled.signal)).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(pc).toMatchObject({ entry: false, running: false, settings: { enabled: false } })
})

test("a start that just finished can still be taken back, and shows as cancelled", async () => {
  const { pc, presence, last } = computer()
  await presence.enable()
  expect(await presence.takeBack()).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(pc).toMatchObject({ entry: false, running: false, settings: { enabled: false } })
  expect(last()).toMatchObject({ action: "enable", working: false, device: { enabled: false }, failure: { code: "cancelled" } })
})

test("taking back a start leaves a helper that was on before it", async () => {
  const { pc, presence } = computer()
  await presence.enable()
  pc.running = false
  await presence.enable()
  expect(await presence.takeBack()).toMatchObject({ ok: true, value: { enabled: true, available: true } })
  expect(pc).toMatchObject({ entry: true, running: true, settings: { enabled: true } })
})

test("turning on what is already on starts nothing again", async () => {
  const { pc, presence } = computer()
  await presence.enable()
  pc.done.length = 0
  expect(await presence.enable()).toMatchObject({ ok: true })
  expect(pc.done).toEqual(["register", "allow"])
})

test("another version of the helper isn't accepted", async () => {
  const { pc, presence } = computer()
  pc.installed = "0.0.9"
  expect(await presence.enable()).toMatchObject({ ok: false, error: { code: "invalid" } })
  expect(pc).toMatchObject({ entry: false, running: false })
})

test("a new window replaces the helper of another version and keeps the consent", async () => {
  const { pc, presence } = computer()
  await presence.enable()
  pc.version = "0.0.9"
  pc.done.length = 0
  expect(await presence.restore()).toMatchObject({ ok: true, value: { enabled: true, available: true, version: "0.1.0" } })
  expect(pc.done).toEqual(["register", "end", "start", "allow"])

  pc.running = false
  expect(await presence.restore()).toMatchObject({ value: { available: true } })
  pc.done.length = 0
  expect(await presence.restore()).toMatchObject({ value: { available: true } })
  expect(pc.done).toEqual([])
})

test("a new window starts no helper the member didn't turn on or switched off", async () => {
  const { pc, presence } = computer()
  expect(await presence.restore()).toMatchObject({ ok: true, value: { enabled: false } })
  await presence.enable()
  Object.assign(pc, { entry: false, running: false })
  pc.done.length = 0
  expect(await presence.restore()).toMatchObject({ ok: true, value: { enabled: false, available: false } })
  expect(pc.done).toEqual([])
})

test("repeated requests share one start, and any of them can cancel it", async () => {
  const { pc, presence } = computer()
  const [first, second] = await Promise.all([presence.enable(), presence.enable()])
  expect(second).toEqual(first)
  expect(pc.done).toEqual(["register", "start", "allow"])
  await presence.stop()

  pc.breaks.add("answer")
  const cancelled = new AbortController()
  const both = [presence.enable(), presence.enable(cancelled.signal)]
  await vi.advanceTimersByTimeAsync(1000)
  cancelled.abort()
  await vi.advanceTimersByTimeAsync(1000)
  for (const result of await Promise.all(both)) expect(result).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(pc).toMatchObject({ entry: false, settings: { enabled: false } })
})

test("stopping removes the startup entry first and keeps the last check-in", async () => {
  const { pc, presence } = computer()
  await presence.enable()
  pc.done.length = 0
  vi.advanceTimersByTime(60_000)
  expect(await presence.stop()).toMatchObject({ ok: true, value: { enabled: false, available: false, lastSeenUtc: "2026-12-19T10:01:00.000Z" } })
  expect(pc.done).toEqual(["remove", "stop", "close", "withdraw"])
  expect(pc.settings).toMatchObject({ enabled: false, lastSeenUtc: "2026-12-19T10:01:00.000Z" })
})

test("a stop during a start waits for it", async () => {
  const { pc, presence } = computer()
  const [on, off] = await Promise.all([presence.enable(), presence.stop()])
  expect([on.ok, off.ok]).toEqual([true, true])
  expect(pc).toMatchObject({ entry: false, running: false, settings: { enabled: false } })
})

test("leaving right after Stop still stops everything", async () => {
  const { pc, presence } = computer()
  await presence.enable()
  const stopped = presence.stop()
  await presence.dispose()
  expect(await stopped).toMatchObject({ ok: true, value: { enabled: false } })
  expect(pc).toMatchObject({ entry: false, running: false, settings: { enabled: false } })
})

test("a helper that doesn't end is reported, and stopping again finishes it", async () => {
  const { pc, presence } = computer()
  await presence.enable()
  pc.breaks.add("close")
  expect(await presence.stop()).toMatchObject({ ok: false, error: { reason: "The helper is still running or still in this computer’s startup." } })
  expect(pc.entry).toBe(false)
  expect(pc.failures).toHaveLength(1)
  pc.breaks.clear()
  expect(await presence.stop()).toMatchObject({ ok: true, value: { enabled: false } })
})

test("starting a lost helper again never withdraws the consent given before", async () => {
  const { pc, presence } = computer()
  await presence.enable()
  pc.running = false
  pc.breaks.add("start")
  expect(await presence.enable()).toMatchObject({ ok: false })
  expect(pc).toMatchObject({ entry: true, settings: { enabled: true } })
  expect(await presence.refresh()).toMatchObject({ value: { enabled: true, available: false } })
})

test("an entry removed outside Workbench shows as disabled", async () => {
  const { pc, presence } = computer()
  await presence.enable()
  pc.entry = false
  expect(await presence.refresh()).toMatchObject({ value: { enabled: false, available: true } })
})

test("an open window follows the helper only while it is turned on", async () => {
  const { pc, presence, last } = computer()
  await presence.refresh()
  presence.watch()
  const quiet = pc.events.length
  await vi.advanceTimersByTimeAsync(CONTACT_INTERVAL_MS)
  expect(pc.events).toHaveLength(quiet)

  await presence.enable()
  await vi.advanceTimersByTimeAsync(CONTACT_INTERVAL_MS)
  expect(last()?.device?.lastSeenUtc).toBe("2026-12-19T10:01:00.000Z")
  pc.silent = true
  await vi.advanceTimersByTimeAsync(CONTACT_INTERVAL_MS * 2)
  expect(last()?.device?.available).toBe(true)
  await vi.advanceTimersByTimeAsync(CONTACT_INTERVAL_MS)
  expect(last()?.device).toMatchObject({ enabled: true, available: false, lastSeenUtc: "2026-12-19T10:01:00.000Z" })

  await presence.dispose()
  const ended = pc.events.length
  await vi.advanceTimersByTimeAsync(CONTACT_INTERVAL_MS * 3)
  expect(pc.events).toHaveLength(ended)
})

const ROWS: Routine[] = [{ id: "1", label: "Mentat · Nightly distiller", selected: true, nextUtc: "2026-12-20T02:00:00.000Z" }, { id: "2", label: "Mentat · New", selected: false }]
const read = (...answers: Result<readonly Routine[]>[]): RoutineSource => ({ read: () => Promise.resolve(answers.length > 1 ? answers.shift() as never : answers[0] as never) })
const refused = (reason: string) => ({ ok: false, error: { code: "denied", reason, recovery: "connect" } }) as const

test("routines come from their products when somebody looks, and stopping leaves them as they are", async () => {
  const { pc, presence, last } = computer({ routines: [read({ ok: true, value: ROWS }), read(refused("Fuseki")), read(refused("Another"))] })
  expect(await presence.enable()).toMatchObject({ value: { routines: [] } })
  expect(last()).toMatchObject({ reading: false, unread: [] })
  await presence.run("status")
  await vi.waitFor(() => expect(last()).toMatchObject({ reading: false, device: { routines: ROWS } }))
  expect(last()?.unread.map(({ reason }) => reason)).toEqual(["Fuseki", "Another"])
  expect(await presence.stop()).toMatchObject({ value: { routines: ROWS } })
  expect(last()).toMatchObject({ device: { routines: ROWS, enabled: false } })
  expect(pc.failures).toEqual([])
})

test("a slow product delays nothing about the helper, and only the newest answer counts", async () => {
  const answers = [Promise.withResolvers<Result<readonly Routine[]>>(), Promise.withResolvers<Result<readonly Routine[]>>()]
  let asked = 0
  const { presence, last } = computer({ routines: [{ read: () => answers[asked++]?.promise ?? Promise.reject(new Error("asked too often")) }] })
  expect(await presence.run("status")).toMatchObject({ ok: true })
  expect(last()).toMatchObject({ working: false, reading: true, device: { routines: [] } })
  expect(await presence.enable()).toMatchObject({ ok: true })
  await presence.run("status")
  answers[1]?.resolve({ ok: true, value: ROWS })
  await vi.waitFor(() => expect(last()?.reading).toBe(false))
  answers[0]?.resolve({ ok: true, value: [] })
  await vi.advanceTimersByTimeAsync(10)
  expect(last()).toMatchObject({ reading: false, device: { routines: ROWS } })
})
