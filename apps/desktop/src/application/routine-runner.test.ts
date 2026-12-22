import type { Failure, Result } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { ProductRoutine } from "./routine-rows.ts"
import { RoutineRunner, type ComputerContact, type ProductAnswer, type RoutineJob, type StartEnding, type StartSource } from "./routine-runner.ts"
import type { RoutineReading } from "./routines.ts"

const COMPUTER = { id: "computer-1", name: "DESKTOP-1" }
const ACCOUNT = { id: "member", name: "member@example.test" }
const ONE_O_CLOCK = "2026-12-22T23:00:00.000Z"
const TOMORROW = "2026-12-23T23:00:00.000Z"
const MINUTE_MS = 60_000
const OFFLINE: { ok: false, error: Failure } = { ok: false, error: { code: "offline", reason: "Connection failed. Mentat didn't answer.", recovery: "retry" } }
const refused = (refusal: string): ProductAnswer<never> => ({ ok: false, refusal, error: { code: "invalid", reason: refusal, recovery: "retry" } })
const done: Result<undefined> = { ok: true, value: undefined }

const routine = (id: string): ProductRoutine => ({
  id, scope: "Shop", name: `Nightly ${id}`, schedule: "0 1 * * *", timeZone: "Europe/Bucharest", isOn: true, canManage: true, paidServices: [],
  reportsTo: "the inbox of Shop in Mentat", nextUtc: ONE_O_CLOCK, hasNoProjects: false, current: null, last: null,
  runner: { computerId: COMPUTER.id, computerName: COMPUTER.name, kind: "Workbench", agent: "codex", account: ACCOUNT, pausedSinceUtc: null },
})

/** A product that has `due` ready, and writes down everything it hears. */
class FakeSource implements StartSource {
  readonly id = "mentat"
  readonly product = "mentat"
  routines = [routine("linker")]
  due: string[] = []
  open: { startId: string, state: "Claimed" | "Running" }[] = []
  stop: string[] = []
  /** Answers of a request in place of the good one, each once. */
  readonly instead = new Map<"contact" | "claim" | "begin" | "end", ProductAnswer<never>>()
  readonly heard: string[] = []
  readonly contacts: ComputerContact[] = []
  readonly endings: (StartEnding & { start: string })[] = []

  list(): Promise<Result<RoutineReading>> {
    this.heard.push("list")
    return Promise.resolve({ ok: true, value: { account: ACCOUNT, routines: this.routines } })
  }

  contact(contact: ComputerContact) {
    this.contacts.push(contact)
    return this.#answer("contact", {
      nowUtc: new Date().toISOString(), open: this.open, stop: this.stop,
      due: this.due.map(id => ({ routineId: id, projectId: null, kind: "Scheduled" as const, scheduledForUtc: ONE_O_CLOCK, name: `Nightly ${id}` })),
      next: this.routines.map(({ id }) => ({ routineId: id, nextUtc: Date.now() < Date.parse(ONE_O_CLOCK) ? ONE_O_CLOCK : TOMORROW })),
    })
  }

  async claim(id: string) {
    const answer = await this.#answer("claim", { startId: `start of ${id}`, instructions: `Run ${id}.`, paidServices: [] }, id)
    if (answer.ok) this.due = this.due.filter(other => other !== id)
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
const ready = vi.fn(() => Promise.resolve(done))
const failed = vi.fn()
let runner: RoutineRunner

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-22T22:59:00Z") })
  source = new FakeSource()
  jobs = []
  wakes = []
  isPaused = false
  ready.mockReset().mockResolvedValue(done)
  failed.mockReset()
  runner = start()
})
afterEach(async () => {
  await runner.dispose()
  vi.useRealTimers()
})

/** The next start of Workbench, with nothing in its memory. */
function start(): RoutineRunner {
  let reading: RoutineReading = { account: ACCOUNT, routines: source.routines }
  return new RoutineRunner({
    computer: COMPUTER, version: "0.9.0", sources: [source], failed,
    book: {
      read: () => Promise.resolve(new Map([["mentat", reading]])),
      write: (_source, kept) => {
        reading = kept
        return Promise.resolve()
      },
    },
    agents: {
      ready,
      work: (job, signal) => new Promise((resolve, reject) => {
        jobs.push({ job, signal, finish: resolve })
        signal.addEventListener("abort", () => reject(new Error("stopped")))
      }),
    },
    wake: { set: at => Promise.resolve(void wakes.push(at)) },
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
  source.due = ["linker", "distiller"]
  await runner.check()
  await vi.advanceTimersByTimeAsync(MINUTE_MS)
  expect(jobs).toHaveLength(1)
  expect(source.contacts.at(-1)?.waiting).toEqual([{ routineId: "distiller", projectId: null, scheduledForUtc: ONE_O_CLOCK, forRoutine: "Nightly linker" }])
  jobs[0]?.finish(done)
  await settled()
  expect(jobs.map(({ job }) => job.prompt)).toEqual(["Run linker.", "Run distiller."])
})

test.each([
  ["AgentBusy", MINUTE_MS, 2],
  ["AlreadyRunning", MINUTE_MS, 2],
  // The answer was lost, so the product may hold the start already.
  [undefined, MINUTE_MS, 2],
  ["RunsElsewhere", 4 * MINUTE_MS, 1],
])("a claim that comes to nothing because of %s is made again after a minute only when that passes", async (refusal, wait, claims) => {
  source.due = ["linker"]
  source.instead.set("claim", refusal === undefined ? OFFLINE : refused(refusal))
  await runner.check()
  // Its product doesn't offer it any more.
  if (claims === 1) source.due = []
  expect(wakes.at(-1)).toEqual(new Date(Math.min(Date.now() + wait, Date.parse(ONE_O_CLOCK))))
  await vi.advanceTimersByTimeAsync(wait)
  expect(source.heard.filter(line => line.startsWith("claim"))).toHaveLength(claims)
  expect(jobs).toHaveLength(claims - 1)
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
  expect(source.heard).toEqual([])
  expect(wakes).toEqual([undefined])
})

test("a check that is asked for while one goes on asks the products once more", async () => {
  await Promise.all([runner.check(), runner.check()])
  expect(source.contacts).toHaveLength(2)
})
