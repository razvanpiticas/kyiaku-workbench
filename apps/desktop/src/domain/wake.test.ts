import { expect, test } from "vitest"

import { nextContact, onThisClock, type Duties } from "./wake.ts"

const NOW = new Date("2026-12-22T23:10:00Z")
const NONE: Duties = { on: false, running: false, waiting: false, due: [] }
const next = (duties: Partial<Duties>) => nextContact({ ...NONE, ...duties }, NOW)?.toISOString()

test("without a routine here nothing wakes this computer", () => {
  expect(next({})).toBeUndefined()
})

test("a routine that is on is asked about every 4 minutes, or at its time if that comes first", () => {
  expect(next({ on: true })).toBe("2026-12-22T23:14:00.000Z")
  expect(next({ on: true, due: [new Date("2026-12-23T00:00:00Z")] })).toBe("2026-12-22T23:14:00.000Z")
  expect(next({ on: true, due: [new Date("2026-12-23T00:00:00Z"), new Date("2026-12-22T23:11:30Z")] })).toBe("2026-12-22T23:11:30.000Z")
})

test("a run is renewed every 2 minutes, also when its routine was turned off meanwhile, and a wait is asked about every minute", () => {
  expect(next({ on: true, running: true })).toBe("2026-12-22T23:12:00.000Z")
  expect(next({ running: true })).toBe("2026-12-22T23:12:00.000Z")
  expect(next({ on: true, running: true, waiting: true })).toBe("2026-12-22T23:11:00.000Z")
})

test("a time that passed is now, never earlier", () => {
  expect(next({ on: true, due: [new Date("2026-12-22T23:00:00Z")] })).toBe(NOW.toISOString())
})

test("a product's time counts from the product's own clock, so a wrong clock here doesn't move it", () => {
  const [at, theirNow] = [new Date("2026-12-23T01:00:00Z"), new Date("2026-12-23T00:58:30Z")]
  expect(onThisClock(at, theirNow, NOW).toISOString()).toBe("2026-12-22T23:11:30.000Z")
  expect(onThisClock(at, theirNow, theirNow)).toEqual(at)
})
