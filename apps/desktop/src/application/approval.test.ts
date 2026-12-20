import { APPROVAL_TIME_MS, approvalSchema, type Approval as ApprovalView } from "@workbench/contracts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { AgentDeletes } from "./agent-deletes.ts"
import { Approval, type Committed, type Concluded, type DeletionSource, type Review } from "./approval.ts"

const TARGET = { project: "KWB", record: "KWB-7" }
const REVIEW: Review = {
  target: TARGET, project: "Workbench", account: { id: "account-1", name: "member@example.test" },
  record: { title: "Agencies", code: "KWB-7", revision: "901", changedAtUtc: "2026-12-19T10:00:00+00:00" },
}

let events: (ApprovalView | undefined)[]
let approval: Approval
const failure = vi.fn()
const review = vi.fn<DeletionSource["review"]>()
const commit = vi.fn<DeletionSource["commit"]>()
const conclude = vi.fn<DeletionSource["conclude"]>()
const source: DeletionSource = { label: "Fuseki", consequence: "It can be restored.", review, commit, conclude }

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ now: 0 })
  events = []
  approval = new Approval({ publish: view => events.push(view), now: () => Date.now(), log: { failure } })
  review.mockResolvedValue({ ok: true, value: REVIEW })
  commit.mockResolvedValue({ outcome: "deleted" })
})
afterEach(() => vi.useRealTimers())

const states = () => events.map(view => view?.state)
const ask = async (extra: object = {}) => {
  const asked = await approval.ask({ source, target: TARGET, signal: new AbortController().signal, ...extra })
  if (!asked.ok) throw new Error(asked.error.reason)
  return { ...asked.value, id: approval.current?.id ?? "" }
}
const settle = () => vi.advanceTimersByTimeAsync(0)

test("the question names the record, the project, the account and the revision that were read", async () => {
  await ask()
  expect(events).toEqual([{
    id: expect.any(String), state: "waiting", product: "Fuseki", project: "Workbench", account: "member@example.test",
    title: "Agencies", code: "KWB-7", changedAtUtc: "2026-12-19T10:00:00+00:00", consequence: "It can be restored.",
  }])
  expect(approvalSchema.parse(approval.current)).toEqual(approval.current)
  expect(commit).not.toHaveBeenCalled()
})

test("one approval deletes once, however often it is pressed", async () => {
  const deleted = vi.fn()
  const { id, decided } = await ask({ deleted })
  for (let press = 0; press < 3; press += 1) approval.decide({ id, choice: "approve" })
  approval.decide({ id, choice: "decline" })
  expect(await decided).toEqual({ state: "deleted" })
  approval.decide({ id, choice: "approve" })
  await settle()
  expect(commit).toHaveBeenCalledExactlyOnceWith(REVIEW, id)
  expect(deleted).toHaveBeenCalledOnce()
  expect(states()).toEqual(["waiting", "verifying", "deleted"])
  approval.decide({ id, choice: "close" })
  expect(approval.current).toBeUndefined()
})

test("a declined question deletes nothing and approves no later one", async () => {
  const first = await ask()
  approval.decide({ id: first.id, choice: "decline" })
  expect(await first.decided).toEqual({ state: "cancelled" })
  approval.decide({ id: first.id, choice: "approve" })
  const second = await ask()
  expect(second.id).not.toBe(first.id)
  // An answer to the first question is none to the second.
  approval.decide({ id: first.id, choice: "approve" })
  await settle()
  expect(approval.current?.state).toBe("waiting")
  expect(commit).not.toHaveBeenCalled()
})

test("one question at a time, also while a record is still read or a delete runs", async () => {
  const held = Promise.withResolvers<Awaited<ReturnType<DeletionSource["review"]>>>()
  review.mockReturnValueOnce(held.promise)
  const first = ask()
  const busy = { ok: false, error: { code: "invalid", reason: "Another delete is waiting in the Workbench console. The member has to finish it first." } }
  const again = () => approval.ask({ source, target: { project: "KWB", record: "KWB-8" }, signal: new AbortController().signal })
  expect(await again()).toMatchObject(busy)
  held.resolve({ ok: true, value: REVIEW })
  const { id } = await first
  expect(await again()).toMatchObject(busy)
  const running = Promise.withResolvers<Committed>()
  commit.mockReturnValueOnce(running.promise)
  approval.decide({ id, choice: "approve" })
  expect(await again()).toMatchObject(busy)
  running.resolve({ outcome: "deleted" })
  await settle()
  expect(await again()).toMatchObject({ ok: true })
})

test("a question that nobody answers in time expires, and the clock decides when the timer is late", async () => {
  const { decided } = await ask()
  await vi.advanceTimersByTimeAsync(APPROVAL_TIME_MS)
  expect(await decided).toEqual({ state: "stale" })
  // The computer slept, so the timer didn't run.
  const second = await ask()
  vi.setSystemTime(Date.now() + APPROVAL_TIME_MS)
  approval.decide({ id: second.id, choice: "approve" })
  expect(await second.decided).toEqual({ state: "stale" })
  expect(commit).not.toHaveBeenCalled()
})

test("the end of the session takes the question back, but not a delete that the member approved", async () => {
  const session = new AbortController()
  const { decided } = await ask({ signal: session.signal })
  session.abort()
  expect(await decided).toEqual({ state: "cancelled" })
  const later = new AbortController()
  const running = Promise.withResolvers<Committed>()
  commit.mockReturnValueOnce(running.promise)
  const second = await ask({ signal: later.signal })
  approval.decide({ id: second.id, choice: "approve" })
  later.abort()
  running.resolve({ outcome: "deleted" })
  expect(await second.decided).toEqual({ state: "deleted" })
  // Nobody is asked for a session that ended while the record was read.
  expect(await approval.ask({ source, target: TARGET, signal: later.signal })).toMatchObject({ ok: false, error: { code: "cancelled" } })
})

test("another account on the site stops the question, and later the delete", async () => {
  const mayUse = vi.fn(() => Promise.resolve(false))
  expect(await approval.ask({ source, target: TARGET, signal: new AbortController().signal, mayUse })).toMatchObject({ ok: false, error: { code: "denied" } })
  expect(events).toEqual([])
  mayUse.mockResolvedValueOnce(true)
  const { id, decided } = await ask({ mayUse })
  approval.decide({ id, choice: "approve" })
  expect(await decided).toEqual({ state: "stale" })
  expect(mayUse).toHaveBeenCalledWith("account-1")
  expect(commit).not.toHaveBeenCalled()
})

test.each<[Committed, string, string | undefined]>([
  [{ outcome: "changed" }, "stale", undefined],
  [{ outcome: "failed", reason: "It holds features." }, "failed", "It holds features."],
])("%o ends as %s", async (committed, state, reason) => {
  commit.mockResolvedValue(committed)
  const { id, decided } = await ask()
  approval.decide({ id, choice: "approve" })
  expect(await decided).toEqual({ state, ...(reason !== undefined && { reason }) })
  expect(approval.current).toMatchObject({ state, ...(reason !== undefined && { reason }) })
})

test("a lost answer is looked up until the product says what happened, and nothing is sent again", async () => {
  commit.mockResolvedValue({ outcome: "uncertain", key: "run-1" })
  conclude.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ outcome: "deleted" })
  const deleted = vi.fn()
  const { id, decided } = await ask({ deleted })
  approval.decide({ id, choice: "approve" })
  await settle()
  expect(approval.current?.state).toBe("reconciling")
  await vi.advanceTimersByTimeAsync(2000)
  expect(await decided).toEqual({ state: "deleted" })
  expect(conclude.mock.calls).toEqual([[REVIEW, "run-1"], [REVIEW, "run-1"]])
  expect(commit).toHaveBeenCalledOnce()
  expect(deleted).toHaveBeenCalledOnce()
})

test("a product that stays away leaves the outcome open, and the member can ask again", async () => {
  commit.mockResolvedValue({ outcome: "uncertain", key: "run-1" })
  conclude.mockRejectedValue(new Error("offline"))
  const { id, decided } = await ask()
  approval.decide({ id, choice: "approve" })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await decided).toEqual({ state: "unconfirmed" })
  conclude.mockReset().mockResolvedValue({ outcome: "kept" })
  approval.decide({ id, choice: "reconcile" })
  await settle()
  expect(approval.current).toMatchObject({ state: "failed", reason: "The request to delete KWB-7 never reached Fuseki." })
  expect(commit).toHaveBeenCalledOnce()
})

test("a product that won't tell this agent what happened is named as the cause, and isn't asked over and over", async () => {
  commit.mockResolvedValue({ outcome: "uncertain", key: "run-1" })
  conclude.mockResolvedValue({ outcome: "hidden", reason: "It belongs to another account." })
  const { id, decided } = await ask()
  approval.decide({ id, choice: "approve" })
  await settle()
  expect(await decided).toEqual({ state: "unconfirmed", reason: "It belongs to another account." })
  expect(approval.current).toMatchObject({ state: "unconfirmed", reason: "It belongs to another account." })
  expect(conclude).toHaveBeenCalledOnce()
  // Once the product stays away instead, the old cause is gone.
  conclude.mockReset().mockRejectedValue(new Error("offline"))
  approval.decide({ id, choice: "reconcile" })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(approval.current?.state).toBe("unconfirmed")
  expect(approval.current?.reason).toBeUndefined()
})

test("a fault on the way ends the question instead of leaving it open", async () => {
  commit.mockRejectedValue(new Error("bug"))
  const { id, decided } = await ask()
  approval.decide({ id, choice: "approve" })
  expect(await decided).toMatchObject({ state: "failed" })
  review.mockRejectedValue(new Error("bug"))
  expect(await approval.ask({ source, target: TARGET, signal: new AbortController().signal })).toMatchObject({ ok: false })
  expect(failure).toHaveBeenCalledTimes(2)
})

test("closing Workbench takes a question back and waits for a delete that left", async () => {
  const first = await ask()
  await approval.dispose()
  expect(await first.decided).toEqual({ state: "cancelled" })
  const running = Promise.withResolvers<Committed>()
  commit.mockReturnValueOnce(running.promise)
  const { id } = await ask()
  approval.decide({ id, choice: "approve" })
  let left = false
  const leaving = approval.dispose().then(() => { left = true })
  await settle()
  expect(left).toBe(false)
  running.resolve({ outcome: "deleted" })
  await leaving
  expect(approval.current?.state).toBe("deleted")
})

test("closing Workbench doesn't wait for a product that stays away, because the next start asks again", async () => {
  commit.mockResolvedValue({ outcome: "uncertain", key: "run-1" })
  conclude.mockRejectedValue(new Error("offline"))
  const { id } = await ask()
  approval.decide({ id, choice: "approve" })
  await settle()
  expect(approval.current?.state).toBe("reconciling")
  let left = false
  const leaving = approval.dispose().then(() => { left = true })
  await settle()
  expect(left).toBe(true)
  await leaving
  expect(conclude).toHaveBeenCalledOnce()
})

test("deletes that left before the last close are looked up one after the other, and never sent again", async () => {
  const other: Review = { ...REVIEW, target: { project: "KWB", record: "KWB-8" }, record: { ...REVIEW.record, title: "KWB-8", code: "KWB-8" } }
  const first = Promise.withResolvers<Concluded>()
  conclude.mockReturnValueOnce(first.promise).mockRejectedValue(new Error("offline"))
  approval.resume([{ source, review: REVIEW, key: "run-1" }, { source, review: other, key: "run-2" }])
  await settle()
  expect(approval.current).toMatchObject({ state: "reconciling", code: "KWB-7" })
  expect(approvalSchema.parse(approval.current)).toEqual(approval.current)
  // Nobody may approve another one meanwhile.
  expect(await approval.ask({ source, target: TARGET, signal: new AbortController().signal })).toMatchObject({ ok: false })
  first.resolve({ outcome: "deleted" })
  await settle()
  expect(approval.current).toMatchObject({ state: "deleted", code: "KWB-7" })
  approval.decide({ id: approval.current?.id ?? "", choice: "close" })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(approval.current).toMatchObject({ state: "unconfirmed", code: "KWB-8" })
  conclude.mockReset().mockResolvedValue({ outcome: "kept" })
  approval.decide({ id: approval.current?.id ?? "", choice: "reconcile" })
  await settle()
  expect(approval.current).toMatchObject({ state: "failed", reason: "The request to delete KWB-8 never reached Fuseki." })
  approval.decide({ id: approval.current?.id ?? "", choice: "close" })
  expect(approval.current).toBeUndefined()
  expect(commit).not.toHaveBeenCalled()
  expect(conclude).toHaveBeenCalledExactlyOnceWith(other, "run-2")
})

test("a tool call answers with the member's decision, and giving it up takes the question back", async () => {
  const deletes = new AgentDeletes(approval)
  const call = new AbortController()
  const declined = deletes.fromTool(source, TARGET, call.signal)
  await settle()
  approval.decide({ id: approval.current?.id ?? "", choice: "decline" })
  expect(await declined).toMatchObject({ ok: true, value: { refused: true, answer: { record: "KWB-7", state: "cancelled" } } })
  const approved = deletes.fromTool(source, TARGET, call.signal)
  await settle()
  approval.decide({ id: approval.current?.id ?? "", choice: "approve" })
  expect(await approved).toMatchObject({ ok: true, value: { refused: false, answer: { record: "KWB-7", state: "deleted" } } })
  const given = deletes.fromTool(source, TARGET, call.signal)
  await settle()
  call.abort()
  expect(await given).toMatchObject({ value: { answer: { state: "cancelled" } } })
})

test("a site's delete answers at once, and the page loads again only after an approval", async () => {
  const deletes = new AgentDeletes(approval)
  const site = { isSignedIn: (account: string) => Promise.resolve(account === "account-1"), refresh: vi.fn() }
  expect(await deletes.fromSite(source, TARGET, site)).toContain("asked the member about “Agencies” in its console. Nothing is deleted yet.")
  approval.decide({ id: approval.current?.id ?? "", choice: "decline" })
  expect(site.refresh).not.toHaveBeenCalled()
  await deletes.fromSite(source, TARGET, site)
  // The site may send the same request again while the question is open.
  expect(await deletes.fromSite(source, TARGET, site)).toContain("Another delete is waiting")
  approval.decide({ id: approval.current?.id ?? "", choice: "approve" })
  await settle()
  expect(site.refresh).toHaveBeenCalledOnce()
  await deletes.fromSite(source, TARGET, site)
  deletes.close()
  expect(approval.current?.state).toBe("cancelled")
})
