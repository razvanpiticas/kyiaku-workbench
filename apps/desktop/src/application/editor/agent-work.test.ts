import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { PageStep } from "../page-tools.ts"
import type { TabStanding } from "./agent-tabs-ports.ts"
import { AgentWork, type AnsweredCall } from "./agent-work.ts"

const PROJECT = "0199f0d0-0000-7000-8000-0000000000a1"
const VIDEO = { projectId: PROJECT }
const RUN = "0199f0d0-0000-7000-8000-0000000000b1"
const MINUTE = 60_000
const changed = vi.fn()
const reports = { standing: vi.fn(), lost: vi.fn() }
/** The project that the product's view shows, or "any" page of it. */
let open: string | undefined
let leftAtMs: number
let work: AgentWork

const answered = (tool: string, request: AnsweredCall["request"], answer: unknown = {}): AnsweredCall => ({ tool, request, isRefused: false, answer })
const refused = (request: AnsweredCall["request"], ...fields: string[]): AnsweredCall =>
  ({ tool: "make_edits", request, isRefused: true, answer: { code: "CONFLICT", message: "", fields: fields.map(name => ({ name, problem: "" })), recovery: "" } })
const started = (operationCode: string | null = "first-cut") => answered("start_run", { editProjectId: PROJECT }, { id: RUN, editProject: { id: PROJECT, name: "My video" }, operationCode })
const edited = answered("make_edits", { runId: RUN })
const stands = (does: TabStanding["does"], says: string | null = null, tab = "one") => work.stands(tab, { program: "Claude Code", does, isOffline: false, says })
/** What the product heard of the agent since the last look. */
const told = () => reports.standing.mock.calls.splice(0).map(([, , waitsFor]) => waitsFor as unknown)
const lost = () => reports.lost.mock.calls.splice(0).map(([work, ...why]: unknown[]) => [(work as { runId: string }).runId === RUN, ...why])

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  open = PROJECT
  leftAtMs = 0
  work = new AgentWork({ reports, pages: { isOpen: page => ("projectId" in page ? page.projectId : "any") === open, wasLeftSince: (_, sinceMs) => leftAtMs >= sinceMs, leadsTo: address => address === PROJECT ? "Project" : address.startsWith("/") ? "Product" : "Elsewhere" }, changed })
  stands("Works")
})
afterEach(() => {
  work.dispose()
  vi.useRealTimers()
})

test("work begins with the run that the product answered, never with one it refused or one on a channel", () => {
  work.heard("one", { ...started(), isRefused: true, answer: { code: "CONFLICT", message: "Claude Code is working on this video.", fields: [], recovery: "" } })
  work.heard("one", answered("start_run", { channelId: PROJECT }, { id: RUN, editProject: null }))
  expect(work.isGoing).toBe(false)
  expect(changed).not.toHaveBeenCalled()
  work.heard("one", started())
  expect(work.workOf("one")).toEqual({ projectId: PROJECT, runId: RUN })
  expect(changed).toHaveBeenCalledOnce()
  expect(reports.standing).toHaveBeenCalledExactlyOnceWith({ projectId: PROJECT, runId: RUN }, "Claude Code", null)
})

test.each([
  ["the agent ended it", answered("end_run", { runId: RUN })],
  ["the agent paused it", answered("pause_run", { runId: RUN })],
  ["somebody cancelled it", answered("cancel_run", { targetRunId: RUN })],
  ["the product refuses it because it is over", refused({ runId: RUN }, "runId")],
])("work is over once %s, and the project remembers the tab", (_, call) => {
  work.heard("one", started())
  for (const other of [edited, refused({ runId: RUN }, "edits[0].from"), answered("end_run", { runId: PROJECT })]) work.heard("one", other)
  expect(work.isGoing).toBe(true)
  work.heard("one", call)
  expect(work.isGoing).toBe(false)
  expect(work.lastOn(VIDEO)).toBe("one")
  work.left("one", "TabClosed")
  expect(work.lastOn(VIDEO)).toBeUndefined()
  expect(lost()).toEqual([])
})

test("the same run can go on in another tab", () => {
  work.heard("one", started())
  work.heard("two", started())
  expect([work.workOf("one"), work.workOf("two")?.runId, work.lastOn(VIDEO)]).toEqual([undefined, RUN, "two"])
})

test("an agent that is gone or can't go on is told at once, with what it said", () => {
  vi.setSystemTime(new Date(2026, 11, 27, 9, 0))
  for (const [stops, why] of [
    [() => work.left("one", "TabClosed"), ["TabClosed", null, null]],
    [() => work.left("one", "ProgramEnded"), ["ProgramEnded", null, null]],
    [() => stands("Failed", "You've hit your 5-hour limit · resets 4pm"), ["Limit", "You've hit your 5-hour limit · resets 4pm", new Date(2026, 11, 27, 16, 0)]],
    [() => stands("Failed", "Not logged in · Please run /login"), ["SignedOut", "Not logged in · Please run /login", null]],
  ] as const) {
    stands("Works")
    work.heard("one", started())
    stops()
    expect(lost()).toEqual([[true, ...why]])
    expect(work.isGoing).toBe(false)
  }
})

test("one that rests for 20 seconds in one go has stopped, and one that waits for the member never has", () => {
  work.heard("one", started())
  stands("Rests")
  vi.advanceTimersByTime(19_999)
  stands("Works")
  stands("Rests")
  vi.advanceTimersByTime(19_999)
  // One that calls doesn't rest, whatever its tab says.
  work.heard("one", edited)
  vi.advanceTimersByTime(19_999)
  stands("Waits")
  vi.advanceTimersByTime(30 * MINUTE)
  expect(lost()).toEqual([])
  stands("Rests")
  vi.advanceTimersByTime(20_000)
  expect(lost()).toEqual([[true, "Rested", null, null]])
})

test("one that works without a connection for 35 seconds has lost the internet, and one that is connected again before goes on", () => {
  const codex = (isOffline: boolean) => work.stands("one", { program: "Codex", does: "Works", isOffline, says: null })
  work.heard("one", started())
  codex(true)
  vi.advanceTimersByTime(34_999)
  codex(false)
  vi.advanceTimersByTime(MINUTE)
  codex(true)
  vi.advanceTimersByTime(34_999)
  // Its screen is read twice a second.
  codex(true)
  expect(lost()).toEqual([])
  vi.advanceTimersByTime(1)
  expect(lost()).toEqual([[true, "NoInternet", null, null]])
})

test("the product hears once a minute that an agent works or waits, and at once what it waits for", () => {
  work.heard("one", started())
  expect(told()).toEqual([null])
  stands("Waits")
  stands("Waits")
  expect(told()).toEqual(["Answer"])
  vi.advanceTimersByTime(2 * MINUTE)
  expect(told()).toEqual(["Answer", "Answer"])
  stands("Works")
  expect(told()).toEqual([null])
  // Nobody can tell what an agent does that never says it.
  stands("Unknown")
  vi.advanceTimersByTime(5 * MINUTE)
  expect(told()).toEqual([])
  work.heard("one", answered("end_run", { runId: RUN }))
  expect(vi.getTimerCount()).toBe(0)
})

test("a project is opened for an agent once, and never after the member had it open since they asked for this work", () => {
  stands("Rests")
  open = undefined
  leftAtMs = Date.now()
  vi.advanceTimersByTime(1000)
  stands("Works")
  expect(work.mayOpen("one", VIDEO)).toBe(true)
  // They asked for it in the project, and left before the agent had begun its work.
  vi.advanceTimersByTime(1000)
  const asked = leftAtMs
  leftAtMs = Date.now()
  vi.advanceTimersByTime(1000)
  work.heard("one", started())
  expect(work.mayOpen("one", VIDEO)).toBe(false)
  // Neither may it press its way there, as long as the project is closed and its work goes on. A page of something else that they ask for opens.
  const click: PageStep = { action: "click", target: { name: "My video" } }
  const goTo = (webUrl: string): PageStep => ({ action: "navigate", webUrl })
  const refuses = (steps: readonly PageStep[], isOnProduct = true, tab = "one") => work.pageRefusalFor(tab, steps, isOnProduct)?.startsWith("The founder left the project") ?? false
  expect([refuses([click]), refuses([goTo(PROJECT)], false), refuses([goTo("/list"), click], false)]).toEqual([true, true, true])
  expect([refuses([{ action: "scroll", deltaY: 5 }]), refuses([click], false), refuses([goTo("https://fuseki.dev"), click]), refuses([goTo("/method")]), refuses([click], true, "two")]).toEqual([false, false, false, false, false])
  open = PROJECT
  expect(refuses([click])).toBe(false)
  open = undefined
  leftAtMs = asked
  expect(work.mayOpen("one", VIDEO)).toBe(true)
  // A question in between, or a word of theirs, doesn't make it another work.
  leftAtMs = Date.now()
  for (const does of ["Waits", "Works", "Rests", "Works"] as const) {
    vi.advanceTimersByTime(1000)
    stands(does)
  }
  expect(work.mayOpen("one", VIDEO)).toBe(false)
  // Its work ends, and it looks once more in the same turn. What it is asked later, with the project closed, is something else.
  work.heard("one", answered("end_run", { runId: RUN }))
  expect(work.mayOpen("one", VIDEO)).toBe(false)
  stands("Rests")
  vi.advanceTimersByTime(1000)
  stands("Works")
  expect(work.mayOpen("one", VIDEO)).toBe(true)
})

test("an agent waits for a closed project, says so while nothing else goes on, and after 20 minutes its work is over", () => {
  work.heard("one", started())
  open = undefined
  told()
  expect(work.waitsForPage("one", VIDEO)).toBe(20 * MINUTE)
  expect(told()).toEqual(["Page"])
  vi.advanceTimersByTime(MINUTE / 2)
  work.heard("one", edited)
  expect(work.waitsForPage("one", VIDEO)).toBe(19.5 * MINUTE)
  expect(told()).toEqual([null, "Page"])
  open = PROJECT
  work.pagesMoved()
  expect(told()).toEqual([null])

  open = undefined
  expect(work.waitsForPage("one", VIDEO)).toBe(20 * MINUTE)
  vi.advanceTimersByTime(20 * MINUTE)
  expect(work.waitsForPage("one", VIDEO)).toBe(0)
  expect(lost()).toEqual([[true, "PageClosed", null, null]])
  // It is told again to end its turn, until it does, and doesn't open the project in place of that.
  expect(work.mayOpen("one", VIDEO)).toBe(false)
  expect(work.waitsForPage("one", VIDEO)).toBe(0)
  stands("Rests")
  expect(work.waitsForPage("one", VIDEO)).toBe(20 * MINUTE)
})

test("nothing of a run passes that the founder stopped, until it goes on", () => {
  const [again, anew] = [{ tool: "start_run", request: { editProjectId: PROJECT, resumedFromRunId: RUN } }, { tool: "start_run", request: { editProjectId: PROJECT } }]
  work.heard("one", started())
  expect([work.refusalFor("one", edited), work.videoRefusalFor("one", false)]).toEqual([undefined, undefined])
  work.stopped(RUN)
  expect(work.isGoing).toBe(false)
  expect([work.refusalFor("one", edited), work.videoRefusalFor("one", false)]).toEqual([expect.stringMatching(/^The founder stopped this work\./), expect.stringMatching(/^The founder stopped this work\./)])
  // One that works on in spite of it doesn't put itself back to work. Another tab may go on, and it may work on a channel.
  for (const start of [again, anew]) expect(work.refusalFor("one", start)).toMatch(/^The founder stopped this work\./)
  expect([work.refusalFor("two", again), work.refusalFor("one", { tool: "start_run", request: { channelId: PROJECT } })]).toEqual([undefined, undefined])
  // Once it rests, whatever it does next is the founder's word.
  stands("Rests")
  expect([work.videoRefusalFor("one", true), work.refusalFor("one", again)]).toEqual([undefined, undefined])
  expect(work.refusalFor("one", edited)).toBeDefined()
  vi.advanceTimersByTime(MINUTE)
  expect(lost()).toEqual([])
  work.heard("two", started())
  expect(work.refusalFor("one", edited)).toBeUndefined()
})

test("a first cut makes no file, and other work does when it is asked to", () => {
  work.heard("one", started())
  expect(work.videoRefusalFor("one", true)).toMatch(/^A first cut makes no file/)
  work.heard("one", started(null))
  expect(work.videoRefusalFor("one", true)).toBeUndefined()
})

test("work on a look is told as such, needs no page of its own, and doesn't begin anew once the founder stopped it", () => {
  const look = "0199f0d0-0000-7000-8000-0000000000d1"
  const [begun, any] = [answered("start_run", { operationCode: "brand-kit" }, { id: RUN, editProject: null, look: { id: look, name: "My look" }, operationCode: "brand-kit" }), { page: "Any" }] as const
  work.heard("one", begun)
  expect([work.isOnLook, work.workOf("one"), work.lastOn({ page: "Looks" }), work.lastOn(VIDEO)]).toEqual([true, { lookId: look, runId: RUN }, "one", undefined])
  expect(reports.standing).toHaveBeenCalledExactlyOnceWith({ lookId: look, runId: RUN }, "Claude Code", null)

  // Nothing of the product is open: it waits for any page, for as long as for a project.
  open = undefined
  told()
  expect([work.mayOpen("one", any), work.waitsForPage("one", any)]).toEqual([true, 20 * MINUTE])
  open = "any"
  work.pagesMoved()
  expect(told()).toEqual(["Page", null])
  expect(work.pageRefusalFor("one", [{ action: "click", target: { name: "My video" } }], true)).toBeUndefined()

  work.stopped(RUN)
  // Without a place it would begin with another look.
  for (const request of [{ operationCode: "brand-kit" }, { lookId: look }, { resumedFromRunId: RUN }]) expect(work.refusalFor("one", { tool: "start_run", request })).toMatch(/^The founder stopped this work\./)
  stands("Rests")
  stands("Works")
  work.heard("one", begun)
  vi.advanceTimersByTime(MINUTE)
  stands("Rests")
  vi.advanceTimersByTime(20_000)
  expect(lost()).toEqual([[true, "Rested", null, null]])
  expect(work.isOnLook).toBe(false)
})
