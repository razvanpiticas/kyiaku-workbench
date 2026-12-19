import { afterEach, beforeEach, expect, test } from "vitest"

import { HttpTracking, pseudonym, trackingAddress } from "../../apps/desktop/src/infrastructure/tracking.ts"
import { COHORT } from "../fixtures/cohort.ts"
import { Collector } from "../fixtures/collector.ts"

const [event] = COHORT.events
if (!event) throw new Error("The cohort is empty")
const never = new AbortController().signal

let collector: Collector
beforeEach(async () => {
  collector = await Collector.start()
})
afterEach(() => collector.stop())

const tracking = (address = collector.address) => new HttpTracking(new URL(address), (url, init) => fetch(url, init))

test("without an address there is no destination", () => {
  expect(trackingAddress(undefined)).toBeUndefined()
  expect(trackingAddress("")).toBeUndefined()
})

test.each(["https://collect.example/events", "http://127.0.0.1:8080/events", "http://[::1]/events", "http://localhost/events"])("%s may receive events", address => {
  expect(trackingAddress(address)?.href).toBe(address)
})

test.each(["collect.example", "http://collect.example/events", "file:///tmp/events", "https://me:hunter2@collect.example/events"])("%s may not, and the reason doesn't repeat it", address => {
  expect(() => trackingAddress(address)).toThrow(/^WORKBENCH_TRACKING_URL isn't an https address$/)
})

test("an event is posted once as it is", async () => {
  expect(await tracking().send(event, never)).toBe("accepted")
  expect(collector.received).toHaveLength(1)
  expect(collector.received[0]).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } })
  expect(JSON.parse(collector.received[0]?.body ?? "")).toEqual(event)
})

test.each([200, 400, 401, 404])("status %i refuses the event for good", async status => {
  collector.status = status
  expect(await tracking().send(event, never)).toBe("refused")
  expect(collector.received).toHaveLength(1)
})

test("a destination in trouble is asked three times", async () => {
  collector.status = 503
  await expect(tracking().send(event, never)).rejects.toThrow("The destination answered 503")
  expect(collector.received).toHaveLength(3)
})

test("a destination that says nothing is given up on", async () => {
  collector.status = 0
  await expect(tracking().send(event, never)).rejects.toThrow()
  expect(collector.received).toHaveLength(3)
})

test("an event never follows a redirect", async () => {
  const elsewhere = await Collector.start()
  collector.redirect = elsewhere.address
  await expect(tracking().send(event, never)).rejects.toThrow()
  expect(elsewhere.received).toEqual([])
  await elsewhere.stop()
})

test("leaving ends an attempt at once", async () => {
  collector.status = 0
  const leaving = new AbortController()
  const sending = tracking().send(event, leaving.signal)
  await expect.poll(() => collector.received.length).toBe(1)
  leaving.abort()
  await expect(sending).rejects.toThrow()
  expect(collector.received).toHaveLength(1)
})

test("an analyst can compute the same pseudonym from the product's own account identifier", () => {
  // printf 'mentat:5f0e' | sha256sum
  expect(pseudonym("mentat:5f0e")).toBe("3261c3d95bacaed832074978e2ac647e855c25ada66a0b5a446296a954cb63da")
})
