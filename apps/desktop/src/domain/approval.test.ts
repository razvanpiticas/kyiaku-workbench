import { expect, test } from "vitest"

import { isOpen, nextState, type ApprovalState, type Choice } from "./approval.ts"

const STATES: readonly ApprovalState[] = ["waiting", "verifying", "reconciling", "deleted", "cancelled", "stale", "failed", "unconfirmed"]
const CHOICES: readonly Choice[] = ["approve", "decline", "reconcile", "close"]

test("only an open question can be approved, and only in time", () => {
  expect(STATES.filter(state => nextState(state, "approve", true) !== undefined)).toEqual(["waiting"])
  expect(nextState("waiting", "approve", true)).toBe("verifying")
  expect(nextState("waiting", "approve", false)).toBe("stale")
})

test("declining is always in time, and an end is only put away", () => {
  expect(nextState("waiting", "decline", false)).toBe("cancelled")
  expect(STATES.filter(state => nextState(state, "close", true) === "gone")).toEqual(["deleted", "cancelled", "stale", "failed", "unconfirmed"])
  expect(STATES.filter(state => nextState(state, "reconcile", true) !== undefined)).toEqual(["unconfirmed"])
})

test("nothing interrupts a delete that is being checked", () => {
  for (const state of ["verifying", "reconciling"] as const) {
    expect(CHOICES.map(choice => nextState(state, choice, true))).toEqual([undefined, undefined, undefined, undefined])
  }
  expect(STATES.filter(isOpen)).toEqual(["waiting", "verifying", "reconciling", "unconfirmed"])
})
