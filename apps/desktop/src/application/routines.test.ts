import type { Agent, Result, RoutinesEvent } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import type { ProductRoutine } from "./routine-rows.ts"
import { Routines, type RoutineReading, type RunnerChoice, type RunnerSource } from "./routines.ts"

const COMPUTER = { id: "computer-1", name: "DESKTOP-1" }
const ACCOUNT = { id: "member", name: "member@example.test" }
const ROUTINE: ProductRoutine = {
  id: "linker", scope: "Shop", name: "Nightly linker", schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isOn: false, canManage: true, paidServices: [],
  reportsTo: "the inbox of Shop in Mentat", nextUtc: "2026-12-22T23:00:00+00:00", hasNoProjects: false, runner: null, current: null, last: null,
}
const HERE = { computerId: COMPUTER.id, computerName: COMPUTER.name, kind: "Workbench", agent: "codex", account: ACCOUNT, pausedSinceUtc: null } as const
const THERE = { ...HERE, computerId: "computer-2", computerName: "DESKTOP-2" }
const AT = "2026-12-22T23:00:24.000Z"

/** A product with one routine, which does what it is told. */
class FakeSource implements RunnerSource {
  readonly id = "mentat"
  readonly product = "mentat"
  readonly label = "Mentat"
  routine: ProductRoutine = ROUTINE
  refusal: Result<never> | undefined
  readonly asked: unknown[] = []
  /** Holds the next list back. */
  held: Promise<unknown> | undefined

  async list(): Promise<Result<RoutineReading>> {
    this.asked.push("list")
    const { routine, refusal } = this
    await this.held
    return refusal ?? { ok: true, value: { account: ACCOUNT, routines: [routine] } }
  }

  setRunner(routine: string, choice: RunnerChoice, account: string): Promise<Result<ProductRoutine>> {
    this.asked.push({ routine, choice, account })
    if (this.refusal) return Promise.resolve(this.refusal)
    this.routine = { ...this.routine, isOn: true, runner: { ...HERE, agent: choice.agent } }
    return Promise.resolve({ ok: true, value: this.routine })
  }

  clearRunner(): Promise<Result<ProductRoutine>> {
    if (this.refusal) return Promise.resolve(this.refusal)
    this.routine = { ...this.routine, isOn: false, runner: null }
    return Promise.resolve({ ok: true, value: this.routine })
  }
}

async function page(options: { booked?: RoutineReading, writes?: () => Promise<void> } = {}) {
  const source = new FakeSource()
  const events: RoutinesEvent[] = []
  const changed = vi.fn()
  const openPage = vi.fn(() => Promise.resolve({ ok: true, value: undefined } as const))
  const failed = vi.fn()
  const routines = await Routines.load({
    computer: COMPUTER, sources: [source], changed, openPage, failed,
    book: { read: () => Promise.resolve(new Map(options.booked && [["mentat", options.booked]])), write: options.writes ?? (() => Promise.resolve()) },
    agent: () => "claude-code",
    agentAccount: agent => Promise.resolve(agent === "codex" ? undefined : "payer@example.test"),
    publish: event => events.push(event),
  })
  return { source, events, changed, openPage, failed, routines, row: () => routines.state.rows[0] }
}

test("something unexpected is told like any other failure, so the page never waits for it", async () => {
  const { source, openPage, failed, routines } = await page()
  source.routine = { ...ROUTINE, last: { state: "Completed", reason: null, atUtc: AT, endedBy: null, url: "https://mentat.business/dashboard/runs?runId=1" } }
  await routines.refresh()
  const unexpected = new Error("no window")
  openPage.mockRejectedValueOnce(unexpected)
  expect(await routines.run({ action: "openReport", id: "mentat/linker" })).toMatchObject({ ok: false, error: { recovery: "retry" } })
  expect(failed).toHaveBeenCalledExactlyOnceWith("changing", unexpected)
  expect(await routines.run({ action: "openReport", id: "mentat/linker" })).toEqual({ ok: true, value: undefined })
})

const refused = (reason: string, recovery: "retry" | "signIn" | "review"): Result<never> => ({ ok: false, error: { code: "invalid", reason, recovery } })

test("a routine is off until the member turns it on here, with the account that they read", async () => {
  const { source, changed, routines, row } = await page()
  await routines.refresh()
  expect(row()).toEqual({
    id: "mentat/linker", source: "mentat", label: "Mentat · Shop · Nightly linker", name: "Nightly linker", schedule: "0 1 * * *", timeZone: "Europe/Bucharest",
    nextUtc: "2026-12-22T23:00:00.000Z", isTicked: false, canManage: true, state: { kind: "off" },
  })

  expect(await routines.plan("mentat/linker")).toEqual({ ok: true, value: {
    id: "mentat/linker", computer: "DESKTOP-1", agent: "claude-code", agentAccount: "payer@example.test", product: "Mentat", account: "member@example.test",
    paidServices: [], reportsTo: "the inbox of Shop in Mentat",
  } })
  expect((await routines.plan("mentat/linker", "codex")).ok).toBe(true)
  expect(row()?.isTicked).toBe(false)
  expect(source.asked).toEqual(["list"])

  expect(await routines.turnOn("mentat/linker", "codex")).toEqual({ ok: true, value: undefined })
  expect(source.asked.at(-1)).toEqual({ routine: "linker", account: "member", choice: { computerId: "computer-1", computerName: "DESKTOP-1", agent: "codex", replaces: null } })
  expect(row()).toMatchObject({ isTicked: true, state: { kind: "on" } })
  expect(changed).toHaveBeenCalledOnce()
  // The agent that does it here is the one that the panel offers from then on.
  expect(await routines.plan("mentat/linker")).toMatchObject({ value: { agent: "codex" } })

  expect(await routines.turnOff("mentat/linker")).toEqual({ ok: true, value: undefined })
  expect(row()).toMatchObject({ isTicked: false, state: { kind: "off" } })
  expect(changed).toHaveBeenCalledTimes(2)
})

test("a refused change leaves the row alone and asks the product how it really is", async () => {
  const { source, changed, routines, row } = await page()
  await routines.refresh()
  source.refusal = refused("This routine runs on DESKTOP-2.", "retry")
  expect(await routines.turnOn("mentat/linker", "codex")).toEqual(source.refusal)
  expect(row()?.isTicked).toBe(false)
  expect(changed).not.toHaveBeenCalled()
  source.refusal = undefined
  source.routine = { ...ROUTINE, isOn: true, runner: THERE }
  await routines.refresh()
  await routines.refresh()
  expect(row()?.state).toEqual({ kind: "elsewhere", computer: "DESKTOP-2", plugin: false })
  expect(await routines.turnOn("mentat/gone", "codex")).toMatchObject({ ok: false, error: { reason: "This routine isn't there any more." } })
})

test("a list that was asked for before a change never undoes it", async () => {
  const { source, routines, row } = await page()
  await routines.refresh()
  const { promise, resolve } = Promise.withResolvers<undefined>()
  source.held = promise
  const reading = routines.refresh()
  await routines.turnOn("mentat/linker", "codex")
  source.held = undefined
  resolve(undefined)
  await reading
  expect(row()?.isTicked).toBe(true)
  expect(source.asked.filter(asked => asked === "list")).toHaveLength(3)
})

test("rows of before stay while nobody is signed in, and go when the product refuses the account", async () => {
  const { source, routines, events } = await page({ booked: { account: ACCOUNT, routines: [ROUTINE] } })
  expect(routines.state.rows).toHaveLength(1)
  source.refusal = refused("Sign in to Mentat to see its routines.", "signIn")
  await routines.refresh()
  // The rows are only brought up to date, which nobody has to see.
  expect(events[0]?.sources[0]).toMatchObject({ reading: false })
  expect(routines.state).toMatchObject({ rows: [{ id: "mentat/linker" }], sources: [{ reading: false, problem: { reason: "Sign in to Mentat to see its routines." } }] })
  source.refusal = refused("Access denied.", "review")
  const again = routines.refresh()
  expect(routines.state.sources[0]?.reading).toBe(true)
  await again
  expect(routines.state).toMatchObject({ rows: [], sources: [{ problem: { recovery: "review" } }] })
  source.refusal = undefined
  await routines.refresh()
  expect(routines.state).toMatchObject({ rows: [{ id: "mentat/linker" }] })
  expect(routines.state.sources[0]).not.toHaveProperty("problem")
})

test("a full disk is said once and forgotten when the rows are kept again", async () => {
  let isFull = true
  const { routines, failed } = await page({ writes: () => isFull ? Promise.reject(new Error("full")) : Promise.resolve() })
  await routines.refresh()
  expect(routines.state).toMatchObject({ unsaved: true, rows: [{ id: "mentat/linker" }] })
  expect(failed).toHaveBeenCalledWith("keeping", expect.any(Error))
  isFull = false
  await routines.refresh()
  expect(routines.state.unsaved).toBe(false)
})

test("the report of the last run opens on the product's own tab", async () => {
  const { source, routines, openPage, row } = await page()
  await routines.refresh()
  expect(await routines.openReport("mentat/linker")).toMatchObject({ ok: false })
  source.routine = { ...ROUTINE, last: { state: "Completed", reason: null, atUtc: AT, endedBy: null, url: "https://mentat.business/run" } }
  await routines.refresh()
  expect(row()?.last).toEqual({ outcome: "Completed", atUtc: AT, hasReport: true })
  expect(await routines.openReport("mentat/linker")).toEqual({ ok: true, value: undefined })
  expect(openPage).toHaveBeenCalledWith("mentat", "https://mentat.business/run")
})

const RUNNING = { kind: "Scheduled", state: "Running", sinceUtc: AT, waitsFor: null, computerName: "DESKTOP-1", startedBy: "Mara" } as const
const ON = { ...ROUTINE, isOn: true, runner: HERE }
const agent: Agent = "codex"
test.each<[string, ProductRoutine, object]>([
  ["off keeps the computer it ran on to itself", { ...ROUTINE, runner: THERE }, { kind: "off" }],
  ["on, with nobody to run it", { ...ROUTINE, isOn: true }, { kind: "noComputer" }],
  ["a plugin on this computer is another one", { ...ON, runner: { ...HERE, kind: "Plugin" } }, { kind: "elsewhere", computer: "DESKTOP-1", plugin: true }],
  ["no project is switched on for it", { ...ON, hasNoProjects: true }, { kind: "noProjects" }],
  ["running here", { ...ON, current: RUNNING }, { kind: "running", sinceUtc: AT }],
  ["claimed there", { ...ON, runner: { ...THERE, agent }, current: { ...RUNNING, state: "Claimed", computerName: "DESKTOP-2" } }, { kind: "runningElsewhere", computer: "DESKTOP-2", sinceUtc: AT }],
  ["running in a session, although it is off", { ...ROUTINE, current: { ...RUNNING, kind: "Session", computerName: null } }, { kind: "inSession", member: "Mara" }],
  ["waiting for the member", { ...ON, current: { ...RUNNING, state: "WaitingForYou" } }, { kind: "question" }],
  ["in line", { ...ON, current: { ...RUNNING, state: "Waiting", waitsFor: { reason: "Queue", name: "Distiller" } } }, { kind: "queued", routine: "Distiller" }],
  ["its agent is busy", { ...ON, current: { ...RUNNING, state: "Waiting", waitsFor: { reason: "AgentBusy", name: "Producer" } } }, { kind: "agentBusy", agent: "Producer" }],
  ["the run before it goes on", { ...ON, current: { ...RUNNING, state: "Waiting", waitsFor: { reason: "StillRunning", name: "Nightly linker" } } }, { kind: "stillRunning" }],
  ["paused on its computer", { ...ON, runner: { ...THERE, pausedSinceUtc: AT } }, { kind: "paused", computer: "DESKTOP-2" }],
])("%s", async (_name, routine, state) => {
  const { source, routines, row } = await page()
  source.routine = routine
  await routines.refresh()
  expect(row()?.state).toEqual(state)
})
