import { expect, test } from "vitest"

import { isAvailable, UNAVAILABLE_AFTER_MS } from "./presence.ts"

const now = new Date("2026-12-19T10:00:00.000Z")
const ago = (ms: number) => new Date(now.getTime() - ms)

test("an answer proves the helper is there, and an empty address proves it isn't", () => {
  expect(isAvailable("answered", undefined, now)).toBe(true)
  expect(isAvailable("absent", now, now)).toBe(false)
})

test("a helper that says nothing counts as there for 90 seconds after its last check-in", () => {
  expect(UNAVAILABLE_AFTER_MS).toBe(90_000)
  expect(isAvailable("silent", ago(89_999), now)).toBe(true)
  expect(isAvailable("silent", ago(90_000), now)).toBe(false)
  expect(isAvailable("silent", undefined, now)).toBe(false)
})
