import type { ConsoleList, Product, Receipt, Result, Site, Trace } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import type { SessionReveals } from "./page-tools.ts"
import { UNSAVED_CHANGES } from "./realm-access.ts"
import { RevealChange, type RecordPage, type RecordStanding, type SavedChange, type SessionLists, type Sight } from "./reveal-change.ts"

const FUSEKI: Product = { id: "fuseki", label: "Fuseki" }
const page = (entity: string): RecordPage =>
  ({ product: "fuseki", label: "Fuseki", entity, webUrl: `https://fuseki.dev/${entity}`, missing: "This item is missing.", isFull: false })
/** The same record under an address that names a project. Without one only the product knows where it is. */
const within = (entity: string, project: string): RecordPage => ({ ...page(entity), webUrl: `https://fuseki.dev/${entity}?project=${project}`, isFull: true })
const change = (entity: string): SavedChange =>
  ({ webUrl: page(entity).webUrl, title: "Same title", verb: "Updated", fields: ["title"], project: "Workbench" })
const signal = new AbortController().signal

let onScreen: Product | undefined
let interrupted: Product | undefined
let admitted: boolean
let reveals: RevealChange
let receipts: Receipt[]
let traces: (Trace | undefined)[]
/** What the page shows of each record as soon as it is followed. */
let sights: Map<string, Sight>
let see: (sight: Sight) => void
/** Another page than the record's own is in its tab. */
let leave: () => void
const visited: Site = { product: "fuseki", access: "member", load: "ready" }
const realms = {
  get onScreen() { return onScreen },
  get interrupted() { return interrupted },
  admits: () => admitted,
  visit: vi.fn((_product: string, _address: string, _by: string, _signal: AbortSignal, _keep?: boolean): Promise<Result<Site>> => Promise.resolve({ ok: true, value: visited })),
  seen: vi.fn((_product: string, limit: AbortSignal): Promise<void> => onScreen ? Promise.resolve() : new Promise((_resolve, reject) => {
    limit.addEventListener("abort", () => reject(limit.reason))
  })),
}
const records = {
  find: vi.fn((webUrl: string) => {
    const [, entity, project] = /^https:\/\/fuseki\.dev\/([\w-]+)(?:\?project=(\w+))?$/.exec(webUrl) ?? []
    if (entity === undefined) return undefined
    return project === undefined ? page(entity) : within(entity, project)
  }),
  read: vi.fn(({ webUrl }: RecordPage): Promise<RecordStanding> => Promise.resolve({ found: true, title: "Title from Fuseki", webUrl })),
}
const marks = {
  follow: vi.fn((record: RecordPage, onSight: (sight: Sight) => void, onLeft: () => void) => {
    see = onSight
    leave = onLeft
    const sight = sights.get(record.entity)
    if (sight) queueMicrotask(() => onSight(sight))
  }),
  join: vi.fn(),
  clear: vi.fn(),
}
const failed = vi.fn()
const measures = { saved: vi.fn(), shown: vi.fn() }
const RUN = "11111111-1111-4111-8111-111111111111"
/** Two tabs of the console. The first one is on screen unless a test says otherwise. */
const [TAB, OTHER] = ["aaaaaaaa-1111-4111-8111-111111111111", "bbbbbbbb-1111-4111-8111-111111111111"] as const
let inFront: string
let agent: SessionReveals & SessionLists
/** The lists of the console in the tab on screen. */
let shownLists: ConsoleList[]
/** What the console lists in each tab. */
let lists: Map<string, Receipt[]>
/** The record that was opened last, as the window hears it. */
let latest: { operationId: string, opening: number } | undefined
/** Lets everything run until a page was asked for. */
const visiting = async (times: number) => { while (realms.visit.mock.calls.length < times) await Promise.resolve() }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  vi.clearAllMocks()
  records.read.mockImplementation(({ webUrl }) => Promise.resolve({ found: true, title: "Title from Fuseki", webUrl }))
  onScreen = FUSEKI
  interrupted = undefined
  admitted = true
  receipts = []
  shownLists = []
  lists = new Map()
  inFront = TAB
  latest = undefined
  traces = []
  sights = new Map([["A-1", { matches: 1, middle: 40.5 }], ["A-2", { matches: 1, middle: 80.5 }]])
  let place = 0
  reveals = new RevealChange({
    realms, records, marks, measures, failed, order: () => ++place,
    inFront: session => session === inFront,
    publish: event => {
      if (event.type === "trace") {
        traces.push(event.trace)
        return
      }
      lists.set(event.session, event.receipts)
      if (event.session === TAB) ({ receipts, latest, lists: shownLists } = event)
    },
  })
  reveals.begin(TAB, RUN)
  agent = reveals.of(TAB)
})
afterEach(() => vi.useRealTimers())

test("only saved changes count for the list that a restart takes away, and a new session starts at none", async () => {
  expect(reveals.saved).toBe(0)
  agent.save(change("A-1"))
  agent.save(change("A-1"))
  await agent.showAddress(page("A-2").webUrl, signal)
  expect(receipts).toHaveLength(3)
  expect(reveals.saved).toBe(2)
  reveals.begin(TAB, RUN)
  expect(reveals.saved).toBe(0)
})

test("a record whose address holds no code gets the one the product names, as a Mentat entry does", async () => {
  const id = agent.save({ ...change("A-1"), code: "CH.NOTES-36" })
  expect(receipts[0]).toMatchObject({ operationId: id, code: "CH.NOTES-36" })
  records.read.mockImplementation(({ webUrl }) => Promise.resolve({ found: true, title: "Title from Mentat", code: "CS-2", webUrl }))
  await agent.showAddress(page("A-2").webUrl, signal)
  expect(receipts.at(-1)).toMatchObject({ code: "CS-2", title: "Title from Mentat" })
})

test("a saved change is listed, opened as the agent's page, outlined and traced", async () => {
  const id = agent.save(change("A-1"))
  expect(receipts).toEqual([{ runId: RUN, operationId: id, at: 1, product: "fuseki", label: "Fuseki", project: "Workbench", title: "Same title", saved: { verb: "Updated", fields: ["title"] } }])
  await agent.showSaved(id, signal)
  expect(realms.visit).toHaveBeenCalledExactlyOnceWith("fuseki", "https://fuseki.dev/A-1", "agent", expect.any(AbortSignal), false)
  expect(receipts).toMatchObject([{ reveal: "shown", title: "Same title" }])
  expect(traces).toEqual([{ operationId: id, product: "fuseki", middle: 40.5 }])
})

test("a quiet change is listed and opens nothing by itself, until the member presses it", async () => {
  const quiet = agent.save({ ...change("A-1"), isQuiet: true })
  await agent.showSaved(quiet, signal)
  expect(realms.visit).not.toHaveBeenCalled()
  expect(receipts).toMatchObject([{ operationId: quiet, saved: { verb: "Updated" } }])
  await reveals.choose(quiet)
  expect(realms.visit).toHaveBeenCalledExactlyOnceWith("fuseki", "https://fuseki.dev/A-1", "member", expect.any(AbortSignal), false)
  expect(receipts).toMatchObject([{ reveal: "shown" }])
  // Nobody was meant to see it by itself, so it says nothing about how often that works.
  expect(measures.saved).not.toHaveBeenCalled()
  expect(measures.shown).not.toHaveBeenCalled()
})

test("two records with the same title stay apart, and only the latest one shown has the line", async () => {
  const [first, second] = [agent.save(change("A-1")), agent.save(change("A-2"))]
  await agent.showSaved(first, signal)
  const before = see
  await agent.showSaved(second, signal)
  expect(traces.at(-1)).toEqual({ operationId: second, product: "fuseki", middle: 80.5 })
  // Whatever still comes from the page before counts no more.
  before({ matches: 1, middle: 1 })
  expect(traces.at(-1)).toMatchObject({ operationId: second })
  expect(marks.clear).toHaveBeenCalled()
})

test("the line goes when the record leaves the view and comes back for the same record", async () => {
  const id = agent.save(change("A-1"))
  await agent.showSaved(id, signal)
  see({ matches: 1 })
  expect(traces.at(-1)).toBeUndefined()
  see({ matches: 0 })
  expect(receipts).toMatchObject([{ reveal: "shown" }])
  see({ matches: 1, middle: 12.5 })
  expect(traces.at(-1)).toEqual({ operationId: id, product: "fuseki", middle: 12.5 })
  // Another tab is in front, whatever its own page still reports.
  onScreen = { id: "mentat", label: "Mentat" }
  see({ matches: 1, middle: 13.5 })
  expect(traces.at(-1)).toBeUndefined()
})

test("two matches are named only when they stay, and one that is left is shown again", async () => {
  sights.set("A-1", { matches: 2 })
  const shown = agent.showAddress("https://fuseki.dev/A-1", signal)
  await vi.advanceTimersByTimeAsync(500)
  expect(receipts).toMatchObject([{ reveal: "opening" }])
  await vi.advanceTimersByTimeAsync(600)
  expect(await shown).toMatchObject({ ok: false, error: { reason: "No unique match" } })
  expect(receipts).toMatchObject([{ reveal: "ambiguous", note: "No unique match" }])
  expect(traces).toEqual([])
  see({ matches: 1, middle: 5.5 })
  expect(receipts[0]).toMatchObject({ reveal: "shown" })
  expect(receipts[0]).not.toHaveProperty("note")
})

test.each([
  [{ found: false, denied: false }, "missing", "This item is missing.", 1, true],
  [{ found: false, denied: true }, "denied", "Access denied", 1, true],
  [{ found: false, denied: false }, "missing", "This item is missing.", 1, false],
  [{ found: false, denied: true }, "denied", "Access denied", 0, false],
] as const)("what the product says about a record decides what the member reads: %j, an address that names everything: %s", async (standing, reveal, note, visits, isFull) => {
  // A record that isn't there has no mark on its page.
  sights.clear()
  records.find.mockImplementationOnce(webUrl => ({ ...page(webUrl.slice(webUrl.lastIndexOf("/") + 1)), isFull }))
  // The page of a record whose address names everything opens while the product is asked, and its answer comes later.
  records.read.mockImplementationOnce(async () => {
    await visiting(isFull ? 1 : 0)
    return standing
  })
  expect(await agent.showAddress("https://fuseki.dev/A-1", signal)).toMatchObject({ ok: false, error: { reason: note } })
  expect(receipts).toMatchObject([{ reveal, note }])
  expect(realms.visit).toHaveBeenCalledTimes(visits)
  if (!isFull) expect(marks.follow).not.toHaveBeenCalled()
  expect(traces).toEqual([])
})

test("a record that the member sees outlined keeps its page, unless something changed it meanwhile", async () => {
  await agent.showAddress("https://fuseki.dev/A-1", signal)
  await agent.showAddress("https://fuseki.dev/A-1", signal)
  await agent.showAddress("https://fuseki.dev/A-2", signal)
  expect(realms.visit.mock.calls.map(([, address, , , keep]) => [address, keep])).toEqual([["https://fuseki.dev/A-1", false], ["https://fuseki.dev/A-1", true], ["https://fuseki.dev/A-2", false]])
  expect(receipts).toMatchObject([{ reveal: "shown" }, { reveal: "shown" }])
})

test("a page without the mark stays open and says that nothing is outlined", async () => {
  sights.clear()
  const shown = agent.showAddress("https://fuseki.dev/A-1", signal)
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await shown).toMatchObject({ ok: false })
  expect(receipts).toMatchObject([{ reveal: "unmarked", note: "The record is open, but it can’t be marked on this page.", title: "Title from Fuseki" }])
  expect(records.read).toHaveBeenCalledOnce()
  // A slow product may still draw it.
  see({ matches: 1, middle: 5.5 })
  expect(receipts).toMatchObject([{ reveal: "shown" }])
})

const offline = () => Promise.reject(new Error("offline"))
test.each([
  ["missing", () => Promise.resolve<RecordStanding>({ found: false, denied: false }), "This item is missing."],
  ["denied", () => Promise.resolve<RecordStanding>({ found: false, denied: true }), "Access denied"],
  ["unmarked", () => Promise.resolve<RecordStanding>({ found: true, webUrl: page("A-1").webUrl }), "The record is open, but it can’t be marked on this page."],
  ["unmarked", offline, "The page is open, but Fuseki didn’t say whether it has this record."],
] as const)("a product that didn't answer at first is asked again before anything is said about an unmarked page: %s", async (reveal, second, note) => {
  sights.clear()
  records.read.mockImplementationOnce(offline).mockImplementationOnce(second)
  const shown = agent.showAddress("https://fuseki.dev/A-1", signal)
  await vi.advanceTimersByTimeAsync(14_000)
  expect(receipts).toMatchObject([{ reveal: "opening" }])
  await vi.advanceTimersByTimeAsync(1000)
  expect(await shown).toMatchObject({ ok: false, error: { reason: note } })
  expect(receipts).toMatchObject([{ reveal, note }])
})

test("a record that appears while the product is asked again counts as shown", async () => {
  sights.clear()
  const answer = Promise.withResolvers<RecordStanding>()
  records.read.mockImplementationOnce(offline).mockReturnValueOnce(answer.promise)
  const shown = agent.showAddress("https://fuseki.dev/A-1", signal)
  await vi.advanceTimersByTimeAsync(15_000)
  see({ matches: 1, middle: 5.5 })
  answer.resolve({ found: false, denied: false })
  expect(await shown).toMatchObject({ ok: true })
  expect(receipts).toMatchObject([{ reveal: "shown" }])
})

test("an untrusted address never opens and leaves nothing in the console", async () => {
  expect(await agent.showAddress("https://elsewhere.test/A-1", signal)).toMatchObject({ ok: false, error: { code: "denied", reason: expect.stringContaining("Untrusted address") } })
  expect(records.read).not.toHaveBeenCalled()
  expect(realms.visit).not.toHaveBeenCalled()
  expect(reveals.state).toEqual([{ type: "receipts", session: TAB, receipts: [], lists: [] }])
})

test("a page that can't open keeps the receipt with the reason", async () => {
  const id = agent.save(change("A-1"))
  realms.visit.mockResolvedValueOnce({ ok: false, error: UNSAVED_CHANGES })
  await agent.showSaved(id, signal)
  expect(receipts).toMatchObject([{ reveal: "failed", note: UNSAVED_CHANGES.reason, saved: { verb: "Updated" } }])
  admitted = false
  await reveals.choose(id)
  expect(receipts).toMatchObject([{ reveal: "failed", note: "Sign in to Fuseki to see this record." }])
  expect(realms.visit).toHaveBeenCalledOnce()
  admitted = true
  ;[onScreen, interrupted] = [undefined, FUSEKI]
  realms.seen.mockRejectedValueOnce(new Error("never"))
  await reveals.choose(id)
  expect(receipts).toMatchObject([{ reveal: "failed", note: "Fuseki couldn’t load this page." }])
})

test("behind another screen the record counts as shown only once the member looks at it", async () => {
  onScreen = undefined
  realms.seen.mockRejectedValueOnce(new Error("covered"))
  expect(await agent.showAddress("https://fuseki.dev/A-1", signal)).toMatchObject({ ok: false, error: { code: "stale" } })
  expect(receipts[0]).not.toHaveProperty("reveal")
  expect(traces).toEqual([])
  onScreen = FUSEKI
  see({ matches: 1, middle: 40.5 })
  expect(receipts).toMatchObject([{ reveal: "shown", title: "Title from Fuseki" }])
})

test("the member's choice wins over what was still to be shown by itself", async () => {
  const [first, second] = [agent.save(change("A-1")), agent.save(change("A-2"))]
  const held = Promise.withResolvers<Result<Site>>()
  realms.visit.mockImplementationOnce((_product, _address, _by, limit) => new Promise((resolve, reject) => {
    limit.addEventListener("abort", () => reject(limit.reason))
    void held.promise.then(resolve)
  }))
  const automatic = agent.showSaved(first, signal)
  await visiting(1)
  await reveals.choose(first)
  await automatic
  await agent.showSaved(second, signal)
  expect(realms.visit.mock.calls.map(([, address, by]) => [address, by])).toEqual([["https://fuseki.dev/A-1", "agent"], ["https://fuseki.dev/A-1", "member"]])
  expect(receipts).toMatchObject([{ reveal: "shown" }, { operationId: second }])
  expect(receipts[1]).not.toHaveProperty("reveal")
  // What is saved from now on opens by itself again.
  await agent.showSaved(agent.save(change("A-2")), signal)
  expect(traces.at(-1)).toMatchObject({ middle: 80.5 })
})

test("an agent that shows a saved record gets the receipt that is there, and a new session starts empty", async () => {
  const id = agent.save(change("A-1"))
  expect(await agent.showAddress("https://fuseki.dev/A-1", signal)).toMatchObject({ ok: true })
  expect(receipts).toMatchObject([{ operationId: id, title: "Same title" }])
  reveals.begin(TAB, "22222222-2222-4222-8222-222222222222")
  expect([receipts, latest, traces.at(-1)]).toEqual([[], undefined, undefined])
  await reveals.choose(id)
  expect(realms.visit).toHaveBeenCalledOnce()
})

/** Answers for a record that only project ONE has. An address without a project is looked up in the one chosen last. */
const livesInOne = (chosen: { project: string }) => ({ entity, webUrl }: RecordPage): Promise<RecordStanding> => {
  const project = new URL(webUrl).searchParams.get("project") ?? chosen.project
  return Promise.resolve(project === "ONE" ? { found: true, title: "In one", webUrl: within(entity, project).webUrl } : { found: false, denied: false })
}

test("a record that was found keeps its full address, whatever project is chosen or named later", async () => {
  const chosen = { project: "ONE" }
  records.read.mockImplementation(livesInOne(chosen))
  expect(await agent.showAddress(page("A-1").webUrl, signal)).toMatchObject({ ok: true })
  chosen.project = "TWO"
  for (const address of [page("A-1"), within("A-1", "ONE"), within("A-1", "TWO")]) {
    expect(await agent.showAddress(address.webUrl, signal)).toMatchObject({ ok: true })
  }
  await reveals.choose(receipts[0]?.operationId ?? "")
  expect(receipts).toMatchObject([{ reveal: "shown", title: "In one" }])
  expect(realms.visit.mock.calls.map(([, address]) => address)).toEqual(Array(5).fill(within("A-1", "ONE").webUrl))
})

test("a record that was missing under one address is found under the next one, and its result opens it", async () => {
  records.read.mockImplementation(livesInOne({ project: "TWO" }))
  for (const address of [page("A-1"), within("A-1", "TWO")]) {
    expect(await agent.showAddress(address.webUrl, signal)).toMatchObject({ ok: false, error: { reason: "This item is missing." } })
  }
  expect(await agent.showAddress(within("A-1", "ONE").webUrl, signal)).toMatchObject({ ok: true })
  await reveals.choose(receipts[0]?.operationId ?? "")
  expect(receipts).toMatchObject([{ reveal: "shown", title: "In one" }])
})

test("every result of a record opens the address that the product confirmed with a change", async () => {
  records.read.mockImplementation(livesInOne({ project: "TWO" }))
  await agent.showAddress(page("A-1").webUrl, signal)
  expect(receipts).toMatchObject([{ reveal: "missing" }])
  agent.save({ ...change("A-1"), webUrl: within("A-1", "ONE").webUrl })
  await reveals.choose(receipts[0]?.operationId ?? "")
  expect(receipts).toMatchObject([{ reveal: "shown" }, { saved: { verb: "Updated" } }])
})

const REPLACED = "Another page was opened in its place."
test("a page that takes the place of the record's is named at once, and never called unmarked", async () => {
  sights.clear()
  const id = agent.save(change("A-1"))
  marks.follow.mockImplementationOnce((_record, onSight, onLeft) => {
    see = onSight
    onLeft()
  })
  // The page was there before anybody looked for the record.
  await reveals.choose(id)
  expect(receipts).toMatchObject([{ reveal: "failed", note: REPLACED }])
  expect(traces).toEqual([])
  // Going back to the record shows it.
  see({ matches: 1, middle: 5.5 })
  expect(receipts[0]).toMatchObject({ reveal: "shown" })
  expect(receipts[0]).not.toHaveProperty("note")

  // It comes while the record is still awaited.
  const shown = agent.showAddress("https://fuseki.dev/A-2", signal)
  await vi.advanceTimersByTimeAsync(3000)
  expect(receipts.at(-1)).toMatchObject({ reveal: "opening" })
  leave()
  expect(await shown).toMatchObject({ ok: false, error: { reason: REPLACED } })
  expect(receipts.at(-1)).toMatchObject({ reveal: "failed", note: REPLACED })
})

test("a page that the member opens after the record was outlined changes nothing about its receipt", async () => {
  await agent.showSaved(agent.save(change("A-1")), signal)
  leave()
  expect(receipts).toMatchObject([{ reveal: "shown" }])
  expect(receipts[0]).not.toHaveProperty("note")
})

test("an ended session leaves the record one press away, and a page that never comes says so", async () => {
  const id = agent.save(change("A-1"))
  const never = (_product: string, _address: string, _by: string, limit: AbortSignal) =>
    new Promise<never>((_resolve, reject) => { limit.addEventListener("abort", () => reject(limit.reason)) })
  realms.visit.mockImplementation(never)
  const ended = new AbortController()
  const ending = agent.showSaved(id, ended.signal)
  await visiting(1)
  ended.abort()
  await ending
  expect(receipts[0]).not.toHaveProperty("reveal")
  const late = new AbortController()
  const waiting = agent.showSaved(id, late.signal)
  await visiting(2)
  late.abort(new DOMException("late", "TimeoutError"))
  await waiting
  expect(receipts).toMatchObject([{ reveal: "failed", note: "The page didn’t answer in time." }])
  realms.visit.mockResolvedValue({ ok: true, value: visited })
})

test("a change counts as saved at once, and as shown only after its own record was outlined", async () => {
  const [first, second] = [agent.save(change("A-1")), agent.save(change("A-2"))]
  const write = (operationId: string) => [{ runId: RUN, operationId }]
  expect(measures.saved.mock.calls).toEqual([write(first), write(second)])
  expect(measures.shown).not.toHaveBeenCalled()

  // Nothing carries the record's id, and then two elements do.
  sights.set("A-1", { matches: 0 })
  const showing = agent.showSaved(first, signal)
  await vi.advanceTimersByTimeAsync(15_000)
  await showing
  see({ matches: 2 })
  await vi.advanceTimersByTimeAsync(1000)
  // It is there and out of view.
  see({ matches: 1 })
  expect(measures.shown).not.toHaveBeenCalled()
  const before = see
  await agent.showSaved(second, signal)
  expect(measures.shown.mock.calls).toEqual([write(second)])
  // The page before it says nothing about its record any more.
  before({ matches: 1, middle: 5.5 })
  expect(measures.shown).toHaveBeenCalledOnce()

  sights.set("A-1", { matches: 1, middle: 5.5 })
  await reveals.choose(first)
  expect(measures.shown.mock.calls).toEqual([write(second), write(first)])
})

test("a record that changed twice counts for the change it was outlined for", async () => {
  const [, second] = [agent.save(change("A-1")), agent.save(change("A-1"))]
  await agent.showSaved(second, signal)
  expect(measures.shown.mock.calls).toEqual([[{ runId: RUN, operationId: second }]])
})

test("a change whose page doesn't open, and a record that was only shown, don't count as shown", async () => {
  admitted = false
  await agent.showSaved(agent.save(change("A-1")), signal)
  admitted = true
  expect(await agent.showAddress("https://fuseki.dev/A-2", signal)).toMatchObject({ ok: true })
  expect(measures.saved).toHaveBeenCalledOnce()
  expect(measures.shown).not.toHaveBeenCalled()
})

test("every opening is announced with the record it is about, also one that fails at once", async () => {
  const [first, second] = [agent.save(change("A-1")), agent.save(change("A-2"))]
  expect(latest).toBeUndefined()
  await agent.showSaved(first, signal)
  expect(latest).toEqual({ operationId: first, opening: 1 })
  admitted = false
  await agent.showSaved(second, signal)
  expect([receipts.at(-1)?.note, latest]).toEqual(["Sign in to Fuseki to see this record.", { operationId: second, opening: 2 }])
  await reveals.choose(second)
  expect(latest).toEqual({ operationId: second, opening: 3 })
})

test("a tab that isn't on screen keeps its changes to itself until the member chooses one", async () => {
  const shown = agent.save(change("A-1"))
  reveals.begin(OTHER, "33333333-3333-4333-8333-333333333333")
  const behind = reveals.of(OTHER)
  await agent.showSaved(shown, signal)
  const before = traces.length
  const id = behind.save(change("A-2"))
  await behind.showSaved(id, signal)
  expect(await behind.showAddress(page("A-3").webUrl, signal)).toMatchObject({ ok: false, error: { reason: expect.stringContaining("another tab of the console") } })
  expect(realms.visit).toHaveBeenCalledOnce()
  expect(traces).toHaveLength(before)
  expect([receipts.map(({ title }) => title), lists.get(OTHER)?.map(({ title }) => title)]).toEqual([["Same title"], ["Same title", "A-3"]])
  inFront = OTHER
  await reveals.choose(id)
  expect(lists.get(OTHER)).toMatchObject([{ operationId: id, reveal: "shown", runId: "33333333-3333-4333-8333-333333333333" }, {}])
  expect(traces.at(-1)).toMatchObject({ operationId: id })
  // The end of one tab takes nothing from the other.
  reveals.end(TAB)
  expect(traces.at(-1)).toMatchObject({ operationId: id })
  expect(reveals.saved).toBe(1)
  reveals.end(OTHER)
  expect(traces.at(-1)).toBeUndefined()
})

test("a list stands in the console in its place, and a press on a row shows that row's record", async () => {
  agent.save(change("A-1"))
  const row = (entity: string, title: string) => ({ webUrl: page(entity).webUrl, title, state: "To do" })
  expect(agent.list({ title: "Fuseki · A08", summary: "2 open", rows: [row("A-2", "Payroll"), row("A-1", "Menu")] })).toEqual({ ok: true, value: { rows: 2 } })
  const [list] = shownLists
  expect(shownLists).toEqual([{ id: expect.any(String), at: 2, title: "Fuseki · A08", summary: "2 open" }])
  expect(receipts.map(({ at, list, title, state }) => ({ at, list, title, state }))).toEqual([
    { at: 1, list: undefined, title: "Same title", state: undefined },
    { at: 3, list: list?.id, title: "Payroll", state: "To do" },
    { at: 4, list: list?.id, title: "Menu", state: "To do" },
  ])
  // The agent's own show of a listed record stands by itself.
  await agent.showAddress(page("A-2").webUrl, signal)
  expect(receipts).toHaveLength(4)
  const listed = receipts[2]?.operationId ?? ""
  await reveals.choose(listed)
  expect(traces.at(-1)).toEqual({ operationId: listed, product: "fuseki", middle: 40.5 })
  // The product names its own record better than an agent.
  expect(receipts[2]).toMatchObject({ reveal: "shown", title: "Title from Fuseki" })
})

test("a list with an address that is no record's own page lists nothing", () => {
  expect(agent.list({ title: "Mixed", rows: [{ webUrl: page("A-1").webUrl, title: "One" }, { webUrl: "https://example.com/x", title: "Two" }] }))
    .toMatchObject({ ok: false, error: { reason: expect.stringMatching(/^Row 2 is no record's own page/) } })
  expect(shownLists).toEqual([])
  expect(receipts).toEqual([])
})
