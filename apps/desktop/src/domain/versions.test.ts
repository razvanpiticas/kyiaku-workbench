import { expect, test } from "vitest"

import { candidate, failing, isNewer, prepared, proven, rejected, relevant, replacement, trying, withoutActive } from "./versions.ts"

test.each([
  ["0.2.0", "0.1.0", true], ["0.10.0", "0.9.9", true], ["1.0.0", "0.99.99", true],
  ["0.1.0", "0.1.0", false], ["0.1.0", "0.2.0", false], ["0.9.9", "1.0.0", false],
  ["0.1.6-dev.50", "0.1.5-dev.49", true], ["0.1.5-dev.43", "0.1.5-dev.42", true], ["0.1.5", "0.1.5-dev.49", true],
  ["0.1.5-dev.49", "0.1.5", false], ["0.1.5-dev.42", "0.1.5-dev.42", false], ["0.1.5-dev.42", "0.1.4", true],
  ["0.1.5-beta.1", "0.1.4", false], ["0.1.5", "0.1", false],
])("%s is newer than %s: %s", (version, than, newer) => {
  expect(isNewer(version, than)).toBe(newer)
})

test("a version runs instead of the installed one only after its trial", () => {
  const ready = prepared({}, "0.2.0")
  expect(replacement(ready, "0.1.0")).toBeUndefined()
  const trial = trying(ready)
  expect(trial).toEqual({ trial: "0.2.0" })
  expect(replacement(trial, "0.1.0")).toBeUndefined()
  expect(replacement(proven(trial), "0.1.0")).toBe("0.2.0")
})

test("a rejected trial returns to the version before it", () => {
  const second = trying(prepared({ active: "0.2.0" }, "0.3.0"))
  expect(rejected(second, "start")).toEqual({ active: "0.2.0", failed: { version: "0.3.0", problem: "start" } })
  expect(rejected(trying(prepared({}, "0.2.0")), "start")).toEqual({ failed: { version: "0.2.0", problem: "start" } })
})

test("a newer installation wins over an older update and makes it irrelevant", () => {
  const versions = { active: "0.2.0", next: "0.3.0", failed: { version: "0.3.0", problem: "start" } }
  expect(replacement(versions, "0.3.0")).toBeUndefined()
  expect(relevant(versions, "0.3.0")).toEqual({})
  expect(relevant(versions, "0.2.0")).toEqual(versions)
  expect(relevant({ active: "0.2.0", trial: "0.3.0" }, "0.3.0")).toEqual({ active: "0.3.0" })
})

test("an installed version that runs for once leaves the newer proven one in place", () => {
  const versions = { active: "0.2.0", failed: { version: "0.3.0", problem: "start" } }
  expect(relevant(versions, "0.1.0")).toEqual(versions)
  expect(replacement(relevant(versions, "0.1.0"), "0.1.0")).toBe("0.2.0")
  expect(replacement(withoutActive(versions), "0.1.0")).toBeUndefined()
})

test("a waiting version is tried only over an older installation", () => {
  const waiting = prepared({}, "0.2.0")
  expect(candidate(waiting, "0.1.0")).toBe("0.2.0")
  expect(candidate(waiting, "0.2.0")).toBeUndefined()
  expect(candidate(waiting, "0.5.0")).toBeUndefined()
  expect(candidate({ active: "0.2.0" }, "0.1.0")).toBeUndefined()
})

test("a started download counts as failed until it is ready, and leaves what runs alone", () => {
  const started = failing({ active: "0.2.0" }, "0.3.0", "interrupted")
  expect(started).toEqual({ active: "0.2.0", failed: { version: "0.3.0", problem: "interrupted" } })
  expect(prepared(started, "0.3.0")).toEqual({ active: "0.2.0", next: "0.3.0" })
})
