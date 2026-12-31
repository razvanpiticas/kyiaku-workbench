import type { Agent, Result, RoutinesEvent } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import type { ProductAnswer } from "./product-answer.ts"
import type { BookedRoutines, RoutineReading } from "./routine-book.ts"
import type { RunnerChoice, RunnerSource } from "./routine-lists.ts"
import type { ProductRoutine } from "./routine-rows.ts"
import { Routines, type AgentStanding } from "./routines.ts"

const COMPUTER = { id: "computer-1", name: "DESKTOP-1" }
const ACCOUNT = { id: "member", name: "member@example.test" }
const ROUTINE: ProductRoutine = {
  id: "linker", projectId: null, scope: "Shop", name: "Nightly linker", schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isOn: false, canManage: true, paidServices: [],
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
  readonly routinesPer = "project"
  adminOnly = false
  routine: ProductRoutine = ROUTINE
  refusal: ProductAnswer<never> | undefined
  account = ACCOUNT
  readonly asked: unknown[] = []
  /** Holds the next list back. */
  held: Promise<unknown> | undefined

  /** Another account that is still signed in, and may see the routine. */
  other: typeof ACCOUNT | undefined

  async list(_signal: AbortSignal, as?: string): Promise<ProductAnswer<RoutineReading>> {
    this.asked.push("list")
    if (as !== undefined && as === this.other?.id) return { ok: true, value: { account: this.other, routines: [this.routine] } }
    const { routine, refusal, account } = this
    await this.held
    return refusal ?? { ok: true, value: { account, routines: [routine] } }
  }

  setRunner(routine: string, choice: RunnerChoice, account: string): Promise<ProductAnswer<ProductRoutine>> {
    this.asked.push({ routine, choice, account })
    if (this.refusal) return Promise.resolve(this.refusal)
    this.routine = { ...this.routine, isOn: true, runner: { ...HERE, agent: choice.agent } }
    return Promise.resolve({ ok: true, value: this.routine })
  }

  clearRunner(): Promise<ProductAnswer<ProductRoutine>> {
    if (this.refusal) return Promise.resolve(this.refusal)
    this.routine = { ...this.routine, isOn: false, runner: null }
    return Promise.resolve({ ok: true, value: this.routine })
  }
}

async function page(options: { booked?: BookedRoutines, writes?: () => Promise<void> } = {}) {
  const source = new FakeSource()
  const events: RoutinesEvent[] = []
  const changed = vi.fn()
  const openPage = vi.fn(() => Promise.resolve({ ok: true, value: undefined } as const))
  const failed = vi.fn()
  const done = () => Promise.resolve<Result<undefined>>({ ok: true, value: undefined })
  const runner = { runNow: vi.fn(done), stop: vi.fn(done), isAtWork: vi.fn(() => false), waitsFor: vi.fn<() => string | undefined>(() => undefined) }
  const here = { isPaused: false, standing: { account: "payer@example.test" } as AgentStanding }
  const entries = { isThere: vi.fn(() => Promise.resolve(false)), remove: vi.fn((): Promise<string | undefined> => Promise.resolve(undefined)) }
  const booked = new Map(options.booked && [["mentat", options.booked]])
  const routines = new Routines({
    computer: COMPUTER, sources: [source], entries, changed, openPage, failed, runner,
    book: {
      read: () => booked,
      write: (id, kept) => {
        booked.set(id, kept)
        return options.writes?.() ?? Promise.resolve()
      },
    },
    agent: () => "claude-code",
    standing: agent => Promise.resolve(agent === "codex" ? {} : here.standing),
    isPaused: () => here.isPaused,
    publish: event => events.push(event),
  })
  return { source, here, entries, booked, events, changed, openPage, failed, runner, routines, row: () => routines.state.rows[0] }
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

const refused = (reason: string, recovery: "retry" | "signIn" | "review") => ({ ok: false, error: { code: "invalid", reason, recovery } }) as const

test("a routine is off until the member turns it on here, with the account that they read", async () => {
  const { source, changed, routines, row } = await page()
  await routines.refresh()
  expect(row()).toEqual({
    id: "mentat/linker", source: "mentat", label: "Mentat · Shop · Nightly linker", name: "Nightly linker", schedule: "0 1 * * *", timeZone: "Europe/Bucharest",
    adminOnly: false, nextUtc: "2026-12-22T23:00:00.000Z", isOn: false, isTicked: false, canManage: true, state: { kind: "off" },
  })

  expect(await routines.plan("mentat/linker")).toEqual({ ok: true, value: {
    id: "mentat/linker", computer: "DESKTOP-1", agent: "claude-code", agentAccount: "payer@example.test", product: "Mentat", account: "member@example.test",
    paidServices: [], reportsTo: "the inbox of Shop in Mentat", pluginEntry: false, needs: [],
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
  const { source, routines, events } = await page({ booked: { account: ACCOUNT, routines: [ROUTINE], notStarted: [] } })
  expect(routines.state.rows).toHaveLength(1)
  source.refusal = refused("Sign in to Mentat to see its routines.", "signIn")
  await routines.refresh()
  // The rows are only brought up to date, which nobody has to see.
  expect(events[0]?.sources[0]).toMatchObject({ reading: false })
  expect(routines.state).toMatchObject({ rows: [{ id: "mentat/linker" }], sources: [{ reading: false, problem: { reason: "Sign in to Mentat to see its routines." } }] })
  source.refusal = { ...refused("Access denied.", "review"), denied: ACCOUNT }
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

test("the report of the last run and the question of this one open on the product's own tab", async () => {
  const { source, routines, openPage, row } = await page()
  await routines.refresh()
  for (const action of ["openReport", "openQuestion"] as const) expect(await routines.run({ action, id: "mentat/linker" })).toMatchObject({ ok: false })
  source.routine = { ...ROUTINE, last: { state: "Completed", reason: null, atUtc: AT, endedBy: null, url: "https://mentat.business/run" } }
  await routines.refresh()
  expect(row()?.last).toEqual({ outcome: "Completed", atUtc: AT, hasReport: true })
  expect(await routines.run({ action: "openReport", id: "mentat/linker" })).toEqual({ ok: true, value: undefined })
  expect(openPage).toHaveBeenLastCalledWith("mentat", "https://mentat.business/run")
  source.routine = { ...ROUTINE, current: { ...RUNNING, state: "WaitingForYou" } }
  await routines.refresh()
  expect(await routines.run({ action: "openQuestion", id: "mentat/linker" })).toEqual({ ok: true, value: undefined })
  expect(openPage).toHaveBeenLastCalledWith("mentat", RUNNING.url)
})

test("what is missing is named with the plan, and the routine can't be turned on while background routines are off", async () => {
  const { source, here, routines } = await page()
  await routines.refresh()
  here.isPaused = true
  here.standing = { need: { kind: "tooOld", agent: "claude-code", version: "2.1.200", least: "2.1.259" } }
  source.refusal = refused("Sign in to Mentat to see its routines.", "signIn")
  await routines.refresh()
  expect(await routines.plan("mentat/linker")).toMatchObject({ value: { needs: [{ kind: "background" }, here.standing.need, { kind: "signIn", product: "mentat", label: "Mentat" }] } })
  expect(await routines.turnOn("mentat/linker", "claude-code")).toMatchObject({ ok: false, error: { reason: "Background routines are off." } })
  expect(source.asked).not.toContainEqual(expect.objectContaining({ routine: "linker" }))
})

test("a routine runs now also while it is off and no helper runs, and only with an agent that is ready", async () => {
  const { source, here, runner, routines, row } = await page()
  await routines.refresh()
  here.isPaused = true
  const need = { kind: "signedOut", agent: "claude-code" } as const
  here.standing = { need }
  expect(await routines.run({ action: "runNow", id: "mentat/linker" })).toMatchObject({ ok: true, value: { needs: [need] } })
  expect(runner.runNow).not.toHaveBeenCalled()

  here.standing = {}
  source.routine = { ...ROUTINE, current: { ...RUNNING, kind: "RunNow" } }
  runner.isAtWork.mockReturnValue(true)
  expect(await routines.run({ action: "runNow", id: "mentat/linker" })).toEqual({ ok: true, value: undefined })
  expect(runner.runNow).toHaveBeenCalledExactlyOnceWith({ source: "mentat", routineId: "linker", projectIds: [null], name: "Nightly linker", agent: "claude-code", account: "member" })
  expect(row()).toMatchObject({ isTicked: false, state: { kind: "running" } })

  source.routine = ROUTINE
  runner.isAtWork.mockReturnValue(false)
  expect(await routines.run({ action: "stop", id: "mentat/linker" })).toEqual({ ok: true, value: undefined })
  expect(runner.stop).toHaveBeenCalledExactlyOnceWith("mentat", "linker")
  expect(row()).toMatchObject({ state: { kind: "off" } })

  // Here it has an agent of its own. The product's sentence is the member's answer.
  source.routine = { ...ROUTINE, isOn: true, runner: HERE }
  await routines.refresh()
  const busy = refused("Producer is working on another run.", "retry")
  runner.runNow.mockResolvedValue(busy)
  expect(await routines.run({ action: "runNow", id: "mentat/linker" })).toEqual(busy)
  expect(runner.runNow).toHaveBeenLastCalledWith(expect.objectContaining({ agent: "codex" }))
})

test("a routine moves only from the computer that the member read about, and whoever was faster is read about anew", async () => {
  const { source, changed, routines, row } = await page()
  source.routine = { ...ROUTINE, isOn: true, runner: THERE }
  await routines.refresh()
  expect(await routines.plan("mentat/linker")).toMatchObject({ value: { runsOn: { id: "computer-2", name: "DESKTOP-2", isPluginHere: false } } })

  source.refusal = { ...refused("This routine runs on DESKTOP-3.", "retry"), refusal: "RunsElsewhere" }
  const third = routines.move("mentat/linker", "codex", "computer-2")
  await vi.waitFor(() => expect(source.asked.at(-1)).toBe("list"))
  source.refusal = undefined
  source.routine = { ...ROUTINE, isOn: true, runner: { ...THERE, computerId: "computer-3", computerName: "DESKTOP-3" } }
  await third
  await routines.refresh()
  expect(await routines.plan("mentat/linker", "codex")).toMatchObject({ value: { runsOn: { name: "DESKTOP-3" } } })
  expect(changed).not.toHaveBeenCalled()

  expect(await routines.move("mentat/linker", "codex", "computer-3")).toEqual({ ok: true, value: undefined })
  expect(source.asked).toContainEqual({ routine: "linker", account: "member", choice: { computerId: "computer-1", computerName: "DESKTOP-1", agent: "codex", replaces: "computer-3" } })
  expect(row()).toMatchObject({ isTicked: true, state: { kind: "on" } })
})

test.each([
  ["counts as done when the list says that it runs here", { ...ROUTINE, isOn: true, runner: HERE }, { ok: true }],
  ["failed when the other computer still runs it", { ...ROUTINE, isOn: true, runner: THERE }, { ok: false, error: { code: "timeout" } }],
])("a move without an answer %s", async (_name, after, expected) => {
  const { source, routines } = await page()
  source.routine = { ...ROUTINE, isOn: true, runner: THERE }
  await routines.refresh()
  vi.spyOn(source, "setRunner").mockImplementation(() => {
    source.routine = after
    return Promise.resolve({ ok: false, error: { code: "timeout", reason: "Mentat didn't answer in time.", recovery: "retry" } })
  })
  expect(await routines.move("mentat/linker", "codex", "computer-2")).toMatchObject(expected)
})

const DUE = { routineId: "linker", projectId: null, scheduledForUtc: "2026-12-22T23:00:00Z", reason: "SignedOut" } as const
const SIGN_IN = { kind: "signedOut", product: "Mentat", account: ACCOUNT.name }

test("a routine that was due while its account was away says so until that account is back", async () => {
  const { source, here, booked, routines, row } = await page({ booked: { account: ACCOUNT, routines: [{ ...ROUTINE, isOn: true, runner: HERE }], notStarted: [DUE] } })
  source.refusal = refused("Sign in to Mentat to see its routines.", "signIn")
  await routines.refresh()
  expect(row()).toMatchObject({ isTicked: true, state: SIGN_IN })
  here.isPaused = true
  expect(row()?.state).toEqual({ kind: "paused", computer: "DESKTOP-1" })
  here.isPaused = false

  // Another account sees projects of its own. The routine goes on here as the one that turned it on.
  source.refusal = undefined
  source.account = { id: "other", name: "other@example.test" }
  source.routine = { ...ROUTINE, id: "theirs", name: "Heartbeat" }
  await routines.refresh()
  expect(routines.state.rows.map(({ name, state }) => [name, state])).toEqual([["Heartbeat", { kind: "off" }], ["Nightly linker", SIGN_IN]])

  source.account = ACCOUNT
  source.routine = { ...ROUTINE, isOn: true, runner: HERE }
  await routines.refresh()
  expect(routines.state.rows.map(({ state }) => state)).toEqual([{ kind: "on" }])
  // Its product hasn't heard of it yet.
  expect(booked.get("mentat")?.notStarted).toEqual([DUE])
})

const RUNNING = { kind: "Scheduled", state: "Running", sinceUtc: AT, waitsFor: null, computerName: "DESKTOP-1", startedBy: "Mara", url: "https://mentat.business/inbox?item=1" } as const
const ON = { ...ROUTINE, isOn: true, runner: HERE }
const agent: Agent = "codex"
test.each<[string, ProductRoutine, object]>([
  ["off keeps the computer it ran on to itself", { ...ROUTINE, runner: THERE }, { kind: "off" }],
  ["on, with nobody to run it", { ...ROUTINE, isOn: true }, { kind: "noComputer" }],
  ["a plugin on this computer is another one", { ...ON, runner: { ...HERE, kind: "Plugin" } }, { kind: "elsewhere", computer: "DESKTOP-1", plugin: true }],
  ["no project is switched on for it", { ...ON, hasNoProjects: true }, { kind: "noProjects" }],
  ["running here", { ...ON, current: RUNNING }, { kind: "running", sinceUtc: AT }],
  ["claimed there", { ...ON, runner: { ...THERE, agent }, current: { ...RUNNING, state: "Claimed", computerName: "DESKTOP-2" } }, { kind: "runningElsewhere", computer: "DESKTOP-2", sinceUtc: AT }],
  ["running here through the plugin, which Workbench can't stop", { ...ON, runner: { ...HERE, computerId: "plugin-1", kind: "Plugin" }, current: RUNNING }, { kind: "runningElsewhere", computer: "DESKTOP-1", sinceUtc: AT }],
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

test("Move from the plugin: its entry goes once the routine runs here, and one that stays is said until it is gone", async () => {
  const { source, entries, routines, row } = await page()
  source.routine = { ...ROUTINE, isOn: true, runner: { ...HERE, computerId: "plugin-1", kind: "Plugin" } }
  await routines.refresh()
  entries.isThere.mockResolvedValue(true)
  expect(await routines.plan("mentat/linker")).toMatchObject({ value: { pluginEntry: true, runsOn: { id: "plugin-1", isPluginHere: true } } })

  source.refusal = refused("Mentat didn't answer in time.", "retry")
  expect(await routines.move("mentat/linker", "codex", "plugin-1")).toMatchObject({ ok: false })
  expect(entries.remove).not.toHaveBeenCalled()

  source.refusal = undefined
  entries.remove.mockResolvedValueOnce("Task Scheduler refused it")
  expect(await routines.move("mentat/linker", "codex", "plugin-1")).toEqual({ ok: true, value: undefined })
  expect(source.asked.at(-1)).toMatchObject({ choice: { replaces: "plugin-1" } })
  expect(entries.remove).toHaveBeenCalledExactlyOnceWith("mentat", "linker")
  expect(row()).toMatchObject({ isTicked: true, state: { kind: "on" }, leftEntry: "Task Scheduler refused it" })

  // Retry, while the scheduler doesn't even say what it holds.
  entries.isThere.mockRejectedValueOnce(new Error("no answer"))
  entries.remove.mockRejectedValueOnce(new Error("no answer"))
  await routines.removeEntry("mentat/linker")
  expect(row()?.leftEntry).toBe("this computer's scheduler didn't answer")
  await routines.removeEntry("mentat/linker")
  expect(row()).not.toHaveProperty("leftEntry")
})

test("an entry that an earlier plugin left for a routine without a computer goes too, and nothing is said of one that can't be known", async () => {
  const { source, entries, routines, row } = await page()
  source.routine = { ...ROUTINE, isOn: true }
  await routines.refresh()
  entries.isThere.mockResolvedValueOnce(true)
  await routines.turnOn("mentat/linker", "codex")
  expect(entries.remove).toHaveBeenCalledOnce()

  await routines.turnOff("mentat/linker")
  entries.isThere.mockRejectedValueOnce(new Error("no answer"))
  await routines.turnOn("mentat/linker", "codex")
  expect(entries.remove).toHaveBeenCalledOnce()
  expect(row()).not.toHaveProperty("leftEntry")
})

test.each<[string, Partial<ProductRoutine>, string[] | undefined]>([
  ["names the projects that one for all projects covers, in its order", { projects: [{ id: "b", name: "Studio" }, { id: "a", name: "Shop" }] }, ["Studio", "Shop"]],
  ["says that it covers none", { hasNoProjects: true }, []],
  ["says nothing about projects for every other routine", {}, undefined],
])("the row %s", async (_, given, projects) => {
  const { source, routines, row } = await page()
  source.routine = { ...ROUTINE, ...given }
  await routines.refresh()
  expect(row()?.projects).toEqual(projects)
})

test.each<[string, Partial<ProductRoutine>, { id: string, name: string } | undefined]>([
  ["belongs to its project", { projectId: "a" }, { id: "a", name: "Shop" }],
  ["for all projects belongs to none", { scope: "All projects", projects: [{ id: "a", name: "Shop" }] }, undefined],
  ["that is the product's own belongs to none", { scope: null }, undefined],
])("a routine %s", async (_, given, project) => {
  const { source, routines, row } = await page()
  source.routine = { ...ROUTINE, ...given }
  await routines.refresh()
  expect(row()?.project).toEqual(project)
})

test("one for all projects runs now on each that it covers, and on none when it covers none", async () => {
  const { source, routines, runner } = await page()
  source.routine = { ...ROUTINE, scope: "All projects", projects: [{ id: "a", name: "Shop" }, { id: "b", name: "Studio" }] }
  await routines.refresh()
  await routines.run({ action: "runNow", id: "mentat/linker" })
  expect(runner.runNow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ projectIds: ["a", "b"] }))
  source.routine = { ...ROUTINE, scope: "All projects", hasNoProjects: true }
  await routines.refresh()
  expect(await routines.run({ action: "runNow", id: "mentat/linker" })).toMatchObject({ ok: false, error: { reason: "No projects to scan." } })
  expect(runner.runNow).toHaveBeenCalledOnce()
})

test("one that waits for its turn here says for what, also when its product doesn't keep that", async () => {
  const { source, routines, runner, row } = await page()
  source.routine = { ...ON, scope: null, name: "World scanner" }
  runner.waitsFor.mockReturnValue("Nightly linker")
  await routines.refresh()
  expect(row()?.state).toEqual({ kind: "queued", routine: "Nightly linker" })
  expect(runner.waitsFor).toHaveBeenLastCalledWith("mentat", "linker")
})

test("what only administrators have is told to nobody else, and says no more than that it runs while another machine has it", async () => {
  const { source, routines, row } = await page()
  source.adminOnly = true
  source.refusal = refused("Access denied.", "review")
  await routines.refresh()
  expect(routines.state).toMatchObject({ rows: [], sources: [] })

  source.refusal = undefined
  const current = { kind: "Scheduled", state: "Running", sinceUtc: AT, waitsFor: null, computerName: null, startedBy: "another machine", url: "https://mentat.business/dashboard" } as const
  source.routine = { ...ROUTINE, scope: null, name: "World scanner", isOn: true, runner: HERE, current }
  await routines.refresh()
  expect(routines.state.sources).toHaveLength(1)
  expect(row()).toMatchObject({ label: "Mentat · World scanner", isTicked: true, state: { kind: "heldElsewhere" } })

  // The member switched to an account without the role. The one that the scanner runs as is still signed in.
  const denied = { ...refused("Access denied.", "review"), denied: { id: "other", name: "other@example.test" } }
  source.refusal = denied
  source.other = ACCOUNT
  await routines.refresh()
  expect(row()).toMatchObject({ label: "Mentat · World scanner", isTicked: true })
  expect(routines.state.sources[0]).not.toHaveProperty("problem")

  // That one was signed out, or lost the role.
  source.other = undefined
  await routines.refresh()
  expect(routines.state).toMatchObject({ rows: [], sources: [] })

  // The role was taken away since.
  source.refusal = refused("Access denied.", "review")
  await routines.refresh()
  expect(routines.state).toMatchObject({ rows: [], sources: [] })
})
