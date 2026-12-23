import type { Failure, Result } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { ProductAnswer } from "./product-answer.ts"
import type { BookedRoutines, RoutineReading } from "./routine-book.ts"
import type { ComputerContact, StartSource } from "./routine-contacts.ts"
import type { RoutineJob, StartEnding } from "./routine-jobs.ts"
import type { ProductRoutine } from "./routine-rows.ts"
import { RoutineRunner } from "./routine-runner.ts"

const COMPUTER = { id: "computer-1", name: "DESKTOP-1" }
const ACCOUNT = { id: "member", name: "member@example.test" }
const ONE_O_CLOCK = "2026-12-22T23:00:00.000Z"
const TOMORROW = "2026-12-23T23:00:00.000Z"
const MINUTE_MS = 60_000
const OFFLINE: { ok: false, error: Failure } = { ok: false, error: { code: "offline", reason: "Connection failed. Mentat didn't answer.", recovery: "retry" } }
const SIGNED_OUT: { ok: false, error: Failure } = { ok: false, error: { code: "invalid", reason: "Sign in to Mentat to see its routines.", recovery: "signIn" } }
const refused = (refusal: string): ProductAnswer<never> => ({ ok: false, refusal, error: { code: "invalid", reason: refusal, recovery: "retry" } })
const done: Result<undefined> = { ok: true, value: undefined }

const routine = (id: string): ProductRoutine => ({
  id, projectId: null, scope: "Shop", name: `Nightly ${id}`, schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isOn: true, canManage: true, paidServices: [],
  reportsTo: "the inbox of Shop in Mentat", nextUtc: ONE_O_CLOCK, hasNoProjects: false, current: null, last: null,
  runner: { computerId: COMPUTER.id, computerName: COMPUTER.name, kind: "Workbench", agent: "codex", account: ACCOUNT, pausedSinceUtc: null },
})

/** A product that has `due` ready, and writes down everything it hears. */
class FakeSource implements StartSource {
  readonly id = "mentat"
  readonly product = "mentat"
  adminOnly = false
  routines = [routine("linker")]
  due: string[] = []
  /** The projects that a due routine works on, one start each. */
  projects: (string | null)[] = [null]
  open: { startId: string, state: "Claimed" | "Running" }[] = []
  stop: string[] = []
  /** Answers of a request in place of the good one, each once. */
  readonly instead = new Map<"contact" | "claim" | "begin" | "end", ProductAnswer<never>>()
  readonly heard: string[] = []
  readonly contacts: ComputerContact[] = []
  /** Everybody else gets no answer. */
  signedIn = true
  readonly endings: (StartEnding & { start: string })[] = []

  list(): Promise<Result<RoutineReading>> {
    this.heard.push("list")
    return Promise.resolve({ ok: true, value: { account: ACCOUNT, routines: this.routines } })
  }

  contact(contact: ComputerContact) {
    if (!this.signedIn) return Promise.resolve(SIGNED_OUT)
    this.contacts.push(contact)
    this.routines = this.routines.map(known => ({ ...known, runner: known.runner && { ...known.runner, pausedSinceUtc: contact.isPaused ? new Date().toISOString() : null } }))
    return this.#answer("contact", {
      nowUtc: new Date().toISOString(), open: this.open, stop: this.stop,
      due: this.due.flatMap(id => this.projects.map(projectId => ({ routineId: id, projectId, kind: "Scheduled" as const, scheduledForUtc: ONE_O_CLOCK, name: `Nightly ${id}` }))),
      next: this.routines.map(({ id }) => ({ routineId: id, nextUtc: Date.now() < Date.parse(ONE_O_CLOCK) ? ONE_O_CLOCK : TOMORROW })),
    })
  }

  async claim(id: string, { projectId }: { projectId: string | null }) {
    const name = projectId === null ? id : `${id} on ${projectId}`
    const answer = await this.#answer("claim", { startId: `start of ${name}`, instructions: `Run ${name}.`, paidServices: [] }, name)
    if (answer.ok && projectId !== null) this.projects = this.projects.filter(other => other !== projectId)
    else if (answer.ok) this.due = this.due.filter(other => other !== id)
    return answer
  }

  begin(start: string) {
    return this.#answer("begin", undefined, start)
  }

  end(start: string, ending: StartEnding) {
    this.endings.push({ start, ...ending })
    return this.#answer("end", undefined, start)
  }

  #answer<T>(step: "contact" | "claim" | "begin" | "end", value: T, about?: string): Promise<ProductAnswer<T>> {
    if (about !== undefined) this.heard.push(`${step} ${about}`)
    const instead = this.instead.get(step)
    this.instead.delete(step)
    return Promise.resolve(instead ?? { ok: true, value })
  }
}

let source: FakeSource
let jobs: { job: RoutineJob, signal: AbortSignal, finish: (result: Result<undefined>) => void }[]
let wakes: (Date | undefined)[]
let isPaused: boolean
/** Holds the writing of the next wake back. */
let planned: Promise<undefined> | undefined
const ready = vi.fn(() => Promise.resolve(done))
const failed = vi.fn()
let runner: RoutineRunner
let booked: Map<string, BookedRoutines>

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-22T22:59:00Z") })
  source = new FakeSource()
  booked = new Map([["mentat", { account: ACCOUNT, routines: source.routines, notStarted: [] }]])
  jobs = []
  wakes = []
  isPaused = false
  planned = undefined
  ready.mockReset().mockResolvedValue(done)
  failed.mockReset()
  runner = start()
})
afterEach(async () => {
  await runner.dispose()
  vi.useRealTimers()
})

/** The next start of Workbench, with nothing in its memory but the book. */
function start(): RoutineRunner {
  return new RoutineRunner({
    computer: COMPUTER, version: "0.9.0", sources: [source], failed,
    book: {
      read: () => booked,
      write: (id, kept) => Promise.resolve(void booked.set(id, kept)),
    },
    agents: {
      ready,
      work: (job, signal) => new Promise((resolve, reject) => {
        jobs.push({ job, signal, finish: resolve })
        signal.addEventListener("abort", () => reject(new Error("stopped")))
      }),
    },
    wake: { set: async at => {
      wakes.push(at)
      await planned
    } },
    isPaused: () => isPaused,
    now: () => new Date(),
  })
}

/** Lets a check and everything after it go on until only the clock is missing. */
const settled = () => vi.advanceTimersByTimeAsync(0)

test("a due routine is claimed, begun and then run with the product's own text, and its end is told", async () => {
  await runner.check()
  expect(wakes).toEqual([new Date(ONE_O_CLOCK)])
  source.due = ["linker"]
  const began = vi.fn()
  runner.watch(began)
  await vi.advanceTimersByTimeAsync(MINUTE_MS)

  expect(source.heard).toEqual(["claim linker", "begin start of linker"])
  expect(jobs.map(({ job }) => job)).toEqual([{ agent: "codex", product: "mentat", account: "member", prompt: "Run linker.", paidServices: [] }])
  expect(began).toHaveBeenCalledOnce()
  // It says every two minutes that it is still at it, and the helper would come back then too.
  expect(wakes.at(-1)).toEqual(new Date("2026-12-22T23:02:00Z"))
  await vi.advanceTimersByTimeAsync(2 * MINUTE_MS)
  expect(source.contacts.at(-1)).toMatchObject({ computerId: "computer-1", computerName: "DESKTOP-1", workbenchVersion: "0.9.0", isPaused: false, running: ["start of linker"] })

  let idle = false
  void runner.idle().then(() => { idle = true })
  await settled()
  expect(idle).toBe(false)
  jobs[0]?.finish(done)
  await settled()
  expect(source.endings).toEqual([{ start: "start of linker", outcome: "Ended", reason: null }])
  expect(idle).toBe(true)
  expect(wakes.at(-1)).toEqual(new Date("2026-12-22T23:06:00Z"))
})

test("a second routine waits for the first, says for what, and starts as soon as that ended", async () => {
  source.routines = [routine("linker"), routine("distiller")]
  booked.set("mentat", { account: ACCOUNT, routines: source.routines, notStarted: [] })
  source.due = ["linker", "distiller"]
  await runner.check()
  // Its product hears at once what waits, so its row says so.
  expect(source.contacts).toHaveLength(2)
  expect(jobs).toHaveLength(1)
  expect(source.contacts.at(-1)?.waiting).toEqual([{ routineId: "distiller", projectId: null, scheduledForUtc: ONE_O_CLOCK, forRoutine: "Nightly linker" }])
  jobs[0]?.finish(done)
  await settled()
  expect(jobs.map(({ job }) => job.prompt)).toEqual(["Run linker.", "Run distiller."])
})

test("a routine for all projects works on one project after another, also when the first one fails", async () => {
  source.due = ["linker"]
  source.projects = ["a", "b"]
  await runner.check()
  await vi.advanceTimersByTimeAsync(MINUTE_MS)
  expect(jobs.map(({ job }) => job.prompt)).toEqual(["Run linker on a."])
  expect(source.contacts.at(-1)?.waiting).toEqual([{ routineId: "linker", projectId: "b", scheduledForUtc: ONE_O_CLOCK, forRoutine: "Nightly linker" }])
  jobs[0]?.finish(OFFLINE)
  await settled()
  expect(jobs.map(({ job }) => job.prompt)).toEqual(["Run linker on a.", "Run linker on b."])
})

test.each([
  ["AgentBusy", MINUTE_MS, 2],
  ["AlreadyRunning", MINUTE_MS, 2],
  ["RunsElsewhere", 4 * MINUTE_MS, 1],
])("a claim that comes to nothing because of %s is made again after a minute only when that passes", async (refusal, wait, claims) => {
  source.due = ["linker"]
  source.instead.set("claim", refused(refusal))
  await runner.check()
  // Its product doesn't offer it any more.
  if (claims === 1) source.due = []
  expect(wakes.at(-1)).toEqual(new Date(Math.min(Date.now() + wait, Date.parse(ONE_O_CLOCK))))
  await vi.advanceTimersByTimeAsync(wait)
  expect(source.heard.filter(line => line.startsWith("claim"))).toHaveLength(claims)
  expect(jobs).toHaveLength(claims - 1)
})

test("a claim whose answer was lost is made again at once, with the same key, so the product gives the same start", async () => {
  source.due = ["linker"]
  source.instead.set("claim", OFFLINE)
  const claim = vi.spyOn(source as StartSource, "claim")
  await runner.check()
  await settled()
  expect(new Set(claim.mock.calls.map(([, { key }]) => key)).size).toBe(1)
  expect(source.heard).toEqual(["claim linker", "claim linker", "begin start of linker"])
  expect(jobs).toHaveLength(1)
})

test("a time that comes while nobody is signed in is kept, also over a restart, and told after the sign-in", async () => {
  await runner.check()
  source.signedIn = false
  await vi.advanceTimersByTimeAsync(MINUTE_MS)
  const missed = [{ routineId: "linker", projectId: null, scheduledForUtc: ONE_O_CLOCK, reason: "SignedOut" }]
  expect(booked.get("mentat")?.notStarted).toEqual(missed)
  expect(wakes.at(-1)).toEqual(new Date("2026-12-22T23:04:00Z"))
  await runner.idle()

  await runner.dispose()
  runner = start()
  await runner.check()
  expect(booked.get("mentat")?.notStarted).toEqual(missed)
  source.signedIn = true
  source.due = ["linker"]
  await runner.signedIn("mentat")
  await settled()
  expect(source.contacts.at(-1)?.notStarted).toEqual(missed)
  expect(jobs).toHaveLength(1)
  expect(booked.get("mentat")?.notStarted).toEqual([])
  // The book knows the next time, for a start that can't ask.
  expect(booked.get("mentat")?.routines[0]?.nextUtc).toBe(TOMORROW)

  // Nobody was missing, so nobody is asked.
  const asked = source.contacts.length
  await runner.signedIn("mentat")
  expect(source.contacts).toHaveLength(asked)
})

test("an agent that can't work is told to the product with its own reason, and never begun", async () => {
  source.due = ["linker"]
  ready.mockResolvedValue({ ok: false, error: { code: "denied", reason: "Codex is signed out.", recovery: "signIn" } } as never)
  await runner.check()
  await settled()
  expect(source.heard).toEqual(["claim linker", "end start of linker"])
  expect(source.endings).toEqual([{ start: "start of linker", outcome: "Failed", reason: "Codex is signed out." }])
  expect(jobs).toEqual([])
})

test("an agent that ends with a failure ends its start with that reason", async () => {
  source.due = ["linker"]
  await runner.check()
  await settled()
  jobs[0]?.finish({ ok: false, error: { code: "uncertain", reason: "You've hit your limit.", recovery: "retry" } })
  await settled()
  expect(source.endings).toEqual([{ start: "start of linker", outcome: "Ended", reason: "You've hit your limit." }])
})

test("no agent starts for a start that another claim has", async () => {
  source.due = ["linker"]
  source.instead.set("begin", refused("AlreadyBegun"))
  await runner.check()
  await settled()
  expect(jobs).toEqual([])
  expect(source.endings).toEqual([])
})

test("a run that was stopped in the product ends its agent, and nothing more is told", async () => {
  source.due = ["linker"]
  await runner.check()
  await settled()
  source.stop = ["start of linker"]
  await vi.advanceTimersByTimeAsync(2 * MINUTE_MS)
  expect(jobs[0]?.signal.aborted).toBe(true)
  expect(source.endings).toEqual([])
  await runner.idle()
  expect(failed).not.toHaveBeenCalled()
})

const now = (id: string, projectIds: (string | null)[] = [null]) => runner.runNow({ source: "mentat", routineId: id, projectIds, name: `Nightly ${id}`, agent: "claude-code", account: "member" })

test("what the member runs now goes beside the one that runs on schedule, and neither waits for the other", async () => {
  const claim = vi.spyOn(source as StartSource, "claim")
  expect(await now("heartbeat")).toEqual({ ok: true, value: undefined })
  expect(claim).toHaveBeenCalledExactlyOnceWith("heartbeat", expect.objectContaining({ kind: "RunNow", scheduledForUtc: null, agent: "claude-code" }), "member", expect.anything())
  source.due = ["linker"]
  await runner.check()
  await settled()
  expect(runner.running).toEqual(["Nightly heartbeat", "Nightly linker"])
  expect(["heartbeat", "linker", "distiller"].map(id => runner.isAtWork("mentat", id))).toEqual([true, true, false])
  await vi.advanceTimersByTimeAsync(MINUTE_MS)
  expect(source.contacts.at(-1)).toMatchObject({ running: ["start of heartbeat", "start of linker"] })

  for (const { finish } of jobs) finish(done)
  await runner.idle()
  expect(source.endings.map(({ start }) => start)).toEqual(["start of heartbeat", "start of linker"])
})

test("a routine that is off is renewed while it runs now, and a refusal is the product's own", async () => {
  source.routines = []
  booked.set("mentat", { account: ACCOUNT, routines: [], notStarted: [] })
  isPaused = true
  source.instead.set("claim", refused("AgentBusy"))
  expect(await now("linker")).toMatchObject({ ok: false, error: { reason: "AgentBusy" } })
  source.instead.set("claim", OFFLINE)
  expect(await now("linker")).toEqual({ ok: true, value: undefined })
  await settled()
  const asked = source.contacts.length
  await vi.advanceTimersByTimeAsync(2 * MINUTE_MS)
  expect(source.contacts.slice(asked)).toMatchObject([{ isPaused: true, running: ["start of linker"] }])
  jobs[0]?.finish(done)
  await runner.idle()
  expect(wakes.at(-1)).toBeUndefined()
})

test("a Run now for several projects works on one after another, goes round one that is refused, and ends with the member's Stop", async () => {
  const projects = ["a", "b", "c", "d"]
  source.instead.set("claim", refused("AlreadyRunning"))
  expect(await now("scanner", projects)).toEqual({ ok: true, value: undefined })
  await settled()
  expect(source.heard).toEqual(["claim scanner on a", "claim scanner on b", "begin start of scanner on b"])
  jobs[0]?.finish(OFFLINE)
  await settled()
  expect(jobs.map(({ job }) => job.prompt)).toEqual(["Run scanner on b.", "Run scanner on c."])

  expect(await runner.stop("mentat", "scanner")).toEqual({ ok: true, value: undefined })
  await runner.idle()
  expect(source.endings).toMatchObject([{ outcome: "Ended" }, { start: "start of scanner on c", outcome: "Stopped" }])
  expect(source.heard).not.toContain("claim scanner on d")
  expect(failed).not.toHaveBeenCalled()
})

test("a Stop that comes while the next project is claimed ends that start before an agent begins", async () => {
  await now("scanner", ["a", "b"])
  await settled()
  const { promise, resolve } = Promise.withResolvers<undefined>()
  const claim = source.claim.bind(source)
  vi.spyOn(source, "claim").mockImplementation(async (...asked) => {
    await promise
    return claim(...asked)
  })
  jobs[0]?.finish(done)
  await settled()
  expect(runner.running).toEqual([])
  expect(runner.isAtWork("mentat", "scanner")).toBe(true)
  const stopped = runner.stop("mentat", "scanner")
  resolve(undefined)
  expect(await stopped).toEqual({ ok: true, value: undefined })
  expect(runner.isAtWork("mentat", "scanner")).toBe(false)
  expect(source.endings).toMatchObject([{ outcome: "Ended" }, { start: "start of scanner on b", outcome: "Stopped" }])
  expect(jobs).toHaveLength(1)
})

test("the member's Stop at a scheduled time also ends the projects that wait behind, and leaves other routines in line", async () => {
  source.routines = [routine("scanner"), routine("linker")]
  booked.set("mentat", { account: ACCOUNT, routines: source.routines, notStarted: [] })
  source.due = ["scanner"]
  source.projects = ["a", "b", "c"]
  await runner.check()
  await settled()
  expect(runner.waitsFor("mentat", "scanner")).toBe("Nightly scanner")
  expect(runner.waitsFor("mentat", "linker")).toBeUndefined()
  await runner.stop("mentat", "scanner")
  await settled()
  expect(source.endings.map(({ start, outcome }) => [start, outcome])).toEqual(["b", "c", "a"].map(project => [`start of scanner on ${project}`, "Stopped"]))
  expect(jobs).toHaveLength(1)
  expect(runner.waitsFor("mentat", "scanner")).toBeUndefined()
})

test("the member's Stop ends the agent, and its product hears who stopped it, also when it didn't hear that at first", async () => {
  source.due = ["linker"]
  await runner.check()
  await settled()
  source.instead.set("end", OFFLINE)
  source.open = [{ startId: "start of linker", state: "Running" }]
  expect(await runner.stop("mentat", "linker")).toEqual({ ok: true, value: undefined })
  expect(jobs[0]?.signal.aborted).toBe(true)
  await settled()
  const ending = { start: "start of linker", outcome: "Stopped", reason: null }
  expect(source.endings).toEqual([ending, ending])
  expect(await runner.stop("mentat", "linker")).toMatchObject({ ok: false })
  expect(failed).not.toHaveBeenCalled()
})

test("leaving ends the agent and says so, and the next Workbench ends what the last one couldn't", async () => {
  source.due = ["linker"]
  await runner.check()
  await settled()
  await runner.dispose()
  expect(jobs[0]?.signal.aborted).toBe(true)
  const cutOff = { start: "start of linker", outcome: "Failed", reason: "Workbench stopped during the run on DESKTOP-1." }
  expect(source.endings).toEqual([cutOff])

  source.open = [{ startId: "start of linker", state: "Running" }]
  runner = start()
  await runner.check()
  expect(source.endings).toEqual([cutOff, cutOff])
  expect(jobs).toHaveLength(1)
})

test("an ending that the product didn't hear is told again with its own reason", async () => {
  source.due = ["linker"]
  await runner.check()
  await settled()
  source.instead.set("end", OFFLINE)
  source.open = [{ startId: "start of linker", state: "Running" }]
  jobs[0]?.finish({ ok: false, error: { code: "uncertain", reason: "You've hit your limit.", recovery: "retry" } })
  await settled()
  const ending = { start: "start of linker", outcome: "Ended", reason: "You've hit your limit." }
  expect(source.endings).toEqual([ending, ending])
})

test("a product that can't be asked is asked again, and the times it said last still count", async () => {
  source.instead.set("contact", OFFLINE)
  await runner.check()
  expect(wakes).toEqual([new Date(ONE_O_CLOCK)])
  await runner.idle()
})

test("the book follows a routine that was switched off or moved in the product, also without a window", async () => {
  source.routines = []
  await runner.check()
  expect(source.heard).toEqual(["list"])
  await runner.check()
  expect(source.contacts).toHaveLength(1)
  expect(wakes.at(-1)).toBeUndefined()
})

test("while background routines are off here the product hears that, and nothing starts or wakes", async () => {
  isPaused = true
  source.due = ["linker"]
  await runner.check()
  expect(source.contacts).toMatchObject([{ isPaused: true }])
  // The page shows what the product says of it.
  expect(source.heard).toEqual(["list"])
  expect(booked.get("mentat")?.routines[0]?.runner?.pausedSinceUtc).not.toBeNull()
  expect(wakes).toEqual([undefined])
  await vi.advanceTimersByTimeAsync(10 * MINUTE_MS)
  expect(source.contacts).toHaveLength(1)
})

test("a product that doesn't hear that background routines are off is told again", async () => {
  isPaused = true
  source.instead.set("contact", OFFLINE)
  await runner.check()
  await runner.idle()
  await vi.advanceTimersByTimeAsync(MINUTE_MS)
  expect(source.contacts).toHaveLength(2)
  expect(wakes.at(-1)).toBeUndefined()
})

test("a check that is asked for while one goes on asks the products once more, also when that one only plans the next", async () => {
  await Promise.all([runner.check(), runner.check()])
  expect(source.contacts).toHaveLength(2)
  const { promise, resolve } = Promise.withResolvers<undefined>()
  planned = promise
  const plans = wakes.length
  const first = runner.check()
  await vi.waitFor(() => expect(wakes).toHaveLength(plans + 1))
  const second = runner.check()
  resolve(undefined)
  await Promise.all([first, second])
  expect(source.contacts).toHaveLength(4)
})

test.each([
  ["an administrators' service that refuses the account is forgotten, so nothing of it starts or wakes any more", true, []],
  ["any other product that refuses one contact keeps its routines", false, ["linker"]],
])("%s", async (_name, adminOnly, kept) => {
  source.adminOnly = adminOnly
  source.due = ["linker"]
  source.instead.set("contact", { ok: false, error: { code: "denied", reason: "Access denied.", recovery: "review" } })
  const changed = vi.fn()
  runner.watch(changed)
  await runner.check()
  await settled()
  expect(jobs).toEqual([])
  expect(changed).toHaveBeenCalledTimes(adminOnly ? 1 : 0)
  await vi.advanceTimersByTimeAsync(5 * MINUTE_MS)
  expect(jobs.map(({ job }) => job.prompt)).toEqual(kept.map(id => `Run ${id}.`))
  if (adminOnly) expect(wakes.at(-1)).toBeUndefined()
})
