import type { Approval, HostEvent } from "@workbench/contracts"
import { expect, test } from "vitest"

import { Closing, READ_MS } from "./closing.ts"

const QUESTION: Approval = {
  id: "8d7f0c3e-5f0e-4a53-9a39-3f2a4f0f6a11", state: "waiting", product: "Fuseki", project: "Workbench", account: "member", title: "Old item", code: "KWB-9",
  consequence: "It can't be undone.", changedAtUtc: "2026-12-20T00:00:00Z",
}
const ASKED = { kind: "question", id: QUESTION.id, code: "KWB-9" }
const LEFT = { ...ASKED, kind: "deleting" }

function windowWith(current?: Approval) {
  const now = { current, time: 0 }
  const told: HostEvent[] = []
  const closing = new Closing({ approval: now, now: () => now.time, publish: event => told.push(event) })
  return { now, closing, told }
}

test.each([undefined, "deleted", "cancelled", "stale", "failed", "unconfirmed"] as const)("a window with a delete that is %s closes at once", state => {
  const { closing, told } = windowWith(state && { ...QUESTION, state })
  expect(closing.request()).toBe(true)
  expect(told).toEqual([])
})

test.each([["waiting", ASKED], ["verifying", LEFT], ["reconciling", LEFT]] as const)("a window with a delete that is %s says so first, and closes when the member still wants it", (state, decision) => {
  const { now, closing, told } = windowWith({ ...QUESTION, state })
  expect(closing.request()).toBe(false)
  expect(told).toEqual([{ type: "closing", decision }])
  // The second half of a double click comes before anybody could read it.
  now.time = READ_MS - 1
  expect(closing.request()).toBe(false)
  expect(told).toHaveLength(1)
  now.time = READ_MS
  expect(closing.request()).toBe(true)
})

test("a member who keeps the window open is told again the next time", () => {
  const { now, closing, told } = windowWith(QUESTION)
  closing.request()
  closing.stay()
  expect(told.at(-1)).toEqual({ type: "closing" })
  now.time = 2 * READ_MS
  expect(closing.request()).toBe(false)
  expect(told.at(-1)).toEqual({ type: "closing", decision: ASKED })
})

test("what closing would do follows the decision, and another one is told anew", () => {
  const { now, closing, told } = windowWith(QUESTION)
  closing.follow()
  expect(told).toEqual([])
  closing.request()
  now.time = READ_MS
  now.current = { ...QUESTION, state: "verifying" }
  closing.follow()
  expect(told.at(-1)).toEqual({ type: "closing", decision: LEFT })
  expect(closing.request()).toBe(false)
  now.current = { ...QUESTION, state: "reconciling" }
  closing.follow()
  expect(told).toHaveLength(2)
  now.current = { ...QUESTION, state: "deleted" }
  closing.follow()
  expect(closing.state).toEqual({ type: "closing" })
  expect(closing.request()).toBe(true)
})
