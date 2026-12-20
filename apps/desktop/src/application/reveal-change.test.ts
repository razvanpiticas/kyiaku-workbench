import type { Product, Receipt, Result, Site, Trace } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { UNSAVED_CHANGES } from "./realm-access.ts"
import { RevealChange, type RecordPage, type RecordStanding, type SavedChange, type Sight } from "./reveal-change.ts"

const FUSEKI: Product = { id: "fuseki", label: "Fuseki" }
const page = (entity: string): RecordPage =>
  ({ product: "fuseki", label: "Fuseki", entity, webUrl: `https://fuseki.dev/${entity}`, missing: "This item is missing." })
/** The same record under an address that names a project. */
const within = (entity: string, project: string): RecordPage => ({ ...page(entity), webUrl: `https://fuseki.dev/${entity}?project=${project}` })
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
  visit: vi.fn((_product: string, _address: string, _by: string, _signal: AbortSignal): Promise<Result<Site>> => Promise.resolve({ ok: true, value: visited })),
  seen: vi.fn((_product: string, limit: AbortSignal): Promise<void> => onScreen ? Promise.resolve() : new Promise((_resolve, reject) => {
    limit.addEventListener("abort", () => reject(limit.reason))
  })),
}
const records = {
  find: (webUrl: string) => {
    const [, entity, project] = /^https:\/\/fuseki\.dev\/([\w-]+)(?:\?project=(\w+))?$/.exec(webUrl) ?? []
    if (entity === undefined) return undefined
    return project === undefined ? page(entity) : within(entity, project)
  },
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
  latest = undefined
  traces = []
  sights = new Map([["A-1", { matches: 1, middle: 40.5 }], ["A-2", { matches: 1, middle: 80.5 }]])
  reveals = new RevealChange({
    realms, records, marks, measures, failed,
    publish: event => {
      if (event.type === "receipts") ({ receipts, latest } = event)
      else traces.push(event.trace)
    },
  })
  reveals.begin(RUN)
})
afterEach(() => vi.useRealTimers())

test("only saved changes count for the list that a restart takes away, and a new session starts at none", async () => {
  expect(reveals.saved).toBe(0)
  reveals.save(change("A-1"))
  reveals.save(change("A-1"))
  await reveals.showAddress(page("A-2").webUrl, signal)
  expect(receipts).toHaveLength(3)
  expect(reveals.saved).toBe(2)
  reveals.begin(RUN)
  expect(reveals.saved).toBe(0)
})

test("a saved change is listed, opened as the agent's page, outlined and traced", async () => {
  const id = reveals.save(change("A-1"))
  expect(receipts).toEqual([{ runId: RUN, operationId: id, product: "fuseki", label: "Fuseki", project: "Workbench", title: "Same title", saved: { verb: "Updated", fields: ["title"] } }])
  await reveals.showSaved(id, signal)
  expect(realms.visit).toHaveBeenCalledExactlyOnceWith("fuseki", "https://fuseki.dev/A-1", "agent", expect.any(AbortSignal))
  expect(receipts).toMatchObject([{ reveal: "shown", title: "Same title" }])
  expect(traces).toEqual([{ operationId: id, product: "fuseki", middle: 40.5 }])
})

test("two records with the same title stay apart, and only the latest one shown has the line", async () => {
  const [first, second] = [reveals.save(change("A-1")), reveals.save(change("A-2"))]
  await reveals.showSaved(first, signal)
  const before = see
  await reveals.showSaved(second, signal)
  expect(traces.at(-1)).toEqual({ operationId: second, product: "fuseki", middle: 80.5 })
  // Whatever still comes from the page before counts no more.
  before({ matches: 1, middle: 1 })
  expect(traces.at(-1)).toMatchObject({ operationId: second })
  expect(marks.clear).toHaveBeenCalled()
})

test("the line goes when the record leaves the view and comes back for the same record", async () => {
  const id = reveals.save(change("A-1"))
  await reveals.showSaved(id, signal)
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
  const shown = reveals.showAddress("https://fuseki.dev/A-1", signal)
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
  [{ found: false, denied: false }, "missing", "This item is missing.", 1],
  [{ found: false, denied: true }, "denied", "Access denied", 0],
] as const)("what the product says about a record decides what the member reads: %j", async (standing, reveal, note, visits) => {
  records.read.mockResolvedValueOnce(standing)
  expect(await reveals.showAddress("https://fuseki.dev/A-1", signal)).toMatchObject({ ok: false, error: { reason: note } })
  expect(receipts).toMatchObject([{ reveal, note }])
  expect(realms.visit).toHaveBeenCalledTimes(visits)
  expect(marks.follow).not.toHaveBeenCalled()
  expect(traces).toEqual([])
})

test("a page without the mark stays open and says that nothing is outlined", async () => {
  sights.clear()
  const shown = reveals.showAddress("https://fuseki.dev/A-1", signal)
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
  const shown = reveals.showAddress("https://fuseki.dev/A-1", signal)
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
  const shown = reveals.showAddress("https://fuseki.dev/A-1", signal)
  await vi.advanceTimersByTimeAsync(15_000)
  see({ matches: 1, middle: 5.5 })
  answer.resolve({ found: false, denied: false })
  expect(await shown).toMatchObject({ ok: true })
  expect(receipts).toMatchObject([{ reveal: "shown" }])
})

test("an untrusted address never opens and leaves nothing in the console", async () => {
  expect(await reveals.showAddress("https://elsewhere.test/A-1", signal)).toMatchObject({ ok: false, error: { code: "denied", reason: expect.stringContaining("Untrusted address") } })
  expect(records.read).not.toHaveBeenCalled()
  expect(realms.visit).not.toHaveBeenCalled()
  expect(reveals.state.receipts).toEqual([])
})

test("a page that can't open keeps the receipt with the reason", async () => {
  const id = reveals.save(change("A-1"))
  realms.visit.mockResolvedValueOnce({ ok: false, error: UNSAVED_CHANGES })
  await reveals.showSaved(id, signal)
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
  expect(await reveals.showAddress("https://fuseki.dev/A-1", signal)).toMatchObject({ ok: false, error: { code: "stale" } })
  expect(receipts[0]).not.toHaveProperty("reveal")
  expect(traces).toEqual([])
  onScreen = FUSEKI
  see({ matches: 1, middle: 40.5 })
  expect(receipts).toMatchObject([{ reveal: "shown", title: "Title from Fuseki" }])
})

test("the member's choice wins over what was still to be shown by itself", async () => {
  const [first, second] = [reveals.save(change("A-1")), reveals.save(change("A-2"))]
  const held = Promise.withResolvers<Result<Site>>()
  realms.visit.mockImplementationOnce((_product, _address, _by, limit) => new Promise((resolve, reject) => {
    limit.addEventListener("abort", () => reject(limit.reason))
    void held.promise.then(resolve)
  }))
  const automatic = reveals.showSaved(first, signal)
  await visiting(1)
  await reveals.choose(first)
  await automatic
  await reveals.showSaved(second, signal)
  expect(realms.visit.mock.calls.map(([, address, by]) => [address, by])).toEqual([["https://fuseki.dev/A-1", "agent"], ["https://fuseki.dev/A-1", "member"]])
  expect(receipts).toMatchObject([{ reveal: "shown" }, { operationId: second }])
  expect(receipts[1]).not.toHaveProperty("reveal")
  // What is saved from now on opens by itself again.
  await reveals.showSaved(reveals.save(change("A-2")), signal)
  expect(traces.at(-1)).toMatchObject({ middle: 80.5 })
})

test("an agent that shows a saved record gets the receipt that is there, and a new session starts empty", async () => {
  const id = reveals.save(change("A-1"))
  expect(await reveals.showAddress("https://fuseki.dev/A-1", signal)).toMatchObject({ ok: true })
  expect(receipts).toMatchObject([{ operationId: id, title: "Same title" }])
  reveals.begin("22222222-2222-4222-8222-222222222222")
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
  expect(await reveals.showAddress(page("A-1").webUrl, signal)).toMatchObject({ ok: true })
  chosen.project = "TWO"
  for (const address of [page("A-1"), within("A-1", "ONE"), within("A-1", "TWO")]) {
    expect(await reveals.showAddress(address.webUrl, signal)).toMatchObject({ ok: true })
  }
  await reveals.choose(receipts[0]?.operationId ?? "")
  expect(receipts).toMatchObject([{ reveal: "shown", title: "In one" }])
  expect(realms.visit.mock.calls.map(([, address]) => address)).toEqual(Array(5).fill(within("A-1", "ONE").webUrl))
})

test("a record that was missing under one address is found under the next one, and its result opens it", async () => {
  records.read.mockImplementation(livesInOne({ project: "TWO" }))
  for (const address of [page("A-1"), within("A-1", "TWO")]) {
    expect(await reveals.showAddress(address.webUrl, signal)).toMatchObject({ ok: false, error: { reason: "This item is missing." } })
  }
  expect(await reveals.showAddress(within("A-1", "ONE").webUrl, signal)).toMatchObject({ ok: true })
  await reveals.choose(receipts[0]?.operationId ?? "")
  expect(receipts).toMatchObject([{ reveal: "shown", title: "In one" }])
})

test("every result of a record opens the address that the product confirmed with a change", async () => {
  records.read.mockImplementation(livesInOne({ project: "TWO" }))
  await reveals.showAddress(page("A-1").webUrl, signal)
  expect(receipts).toMatchObject([{ reveal: "missing" }])
  reveals.save({ ...change("A-1"), webUrl: within("A-1", "ONE").webUrl })
  await reveals.choose(receipts[0]?.operationId ?? "")
  expect(receipts).toMatchObject([{ reveal: "shown" }, { saved: { verb: "Updated" } }])
})

const REPLACED = "Another page was opened in its place."
test("a page that takes the place of the record's is named at once, and never called unmarked", async () => {
  sights.clear()
  const id = reveals.save(change("A-1"))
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
  const shown = reveals.showAddress("https://fuseki.dev/A-2", signal)
  await vi.advanceTimersByTimeAsync(3000)
  expect(receipts.at(-1)).toMatchObject({ reveal: "opening" })
  leave()
  expect(await shown).toMatchObject({ ok: false, error: { reason: REPLACED } })
  expect(receipts.at(-1)).toMatchObject({ reveal: "failed", note: REPLACED })
})

test("a page that the member opens after the record was outlined changes nothing about its receipt", async () => {
  await reveals.showSaved(reveals.save(change("A-1")), signal)
  leave()
  expect(receipts).toMatchObject([{ reveal: "shown" }])
  expect(receipts[0]).not.toHaveProperty("note")
})

test("an ended session leaves the record one press away, and a page that never comes says so", async () => {
  const id = reveals.save(change("A-1"))
  const never = (_product: string, _address: string, _by: string, limit: AbortSignal) =>
    new Promise<never>((_resolve, reject) => { limit.addEventListener("abort", () => reject(limit.reason)) })
  realms.visit.mockImplementation(never)
  const ended = new AbortController()
  const ending = reveals.showSaved(id, ended.signal)
  await visiting(1)
  ended.abort()
  await ending
  expect(receipts[0]).not.toHaveProperty("reveal")
  const late = new AbortController()
  const waiting = reveals.showSaved(id, late.signal)
  await visiting(2)
  late.abort(new DOMException("late", "TimeoutError"))
  await waiting
  expect(receipts).toMatchObject([{ reveal: "failed", note: "The page didn’t answer in time." }])
  realms.visit.mockResolvedValue({ ok: true, value: visited })
})

test("a change counts as saved at once, and as shown only after its own record was outlined", async () => {
  const [first, second] = [reveals.save(change("A-1")), reveals.save(change("A-2"))]
  const write = (operationId: string) => [{ runId: RUN, operationId }]
  expect(measures.saved.mock.calls).toEqual([write(first), write(second)])
  expect(measures.shown).not.toHaveBeenCalled()

  // Nothing carries the record's id, and then two elements do.
  sights.set("A-1", { matches: 0 })
  const showing = reveals.showSaved(first, signal)
  await vi.advanceTimersByTimeAsync(15_000)
  await showing
  see({ matches: 2 })
  await vi.advanceTimersByTimeAsync(1000)
  // It is there and out of view.
  see({ matches: 1 })
  expect(measures.shown).not.toHaveBeenCalled()
  const before = see
  await reveals.showSaved(second, signal)
  expect(measures.shown.mock.calls).toEqual([write(second)])
  // The page before it says nothing about its record any more.
  before({ matches: 1, middle: 5.5 })
  expect(measures.shown).toHaveBeenCalledOnce()

  sights.set("A-1", { matches: 1, middle: 5.5 })
  await reveals.choose(first)
  expect(measures.shown.mock.calls).toEqual([write(second), write(first)])
})

test("a record that changed twice counts for the change it was outlined for", async () => {
  const [, second] = [reveals.save(change("A-1")), reveals.save(change("A-1"))]
  await reveals.showSaved(second, signal)
  expect(measures.shown.mock.calls).toEqual([[{ runId: RUN, operationId: second }]])
})

test("a change whose page doesn't open, and a record that was only shown, don't count as shown", async () => {
  admitted = false
  await reveals.showSaved(reveals.save(change("A-1")), signal)
  admitted = true
  expect(await reveals.showAddress("https://fuseki.dev/A-2", signal)).toMatchObject({ ok: true })
  expect(measures.saved).toHaveBeenCalledOnce()
  expect(measures.shown).not.toHaveBeenCalled()
})

test("every opening is announced with the record it is about, also one that fails at once", async () => {
  const [first, second] = [reveals.save(change("A-1")), reveals.save(change("A-2"))]
  expect(latest).toBeUndefined()
  await reveals.showSaved(first, signal)
  expect(latest).toEqual({ operationId: first, opening: 1 })
  admitted = false
  await reveals.showSaved(second, signal)
  expect([receipts.at(-1)?.note, latest]).toEqual(["Sign in to Fuseki to see this record.", { operationId: second, opening: 2 }])
  await reveals.choose(second)
  expect(latest).toEqual({ operationId: second, opening: 3 })
})
