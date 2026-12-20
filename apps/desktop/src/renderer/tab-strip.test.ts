import { expect, test } from "vitest"

import { outOfView } from "./tab-strip.ts"

const tabs = [{ left: 0, right: 72 }, { left: 72, right: 144 }, { left: 144, right: 216 }]

test("every tab fits, and no side hides one", () => {
  expect(outOfView({ left: 0, right: 216 }, tabs)).toEqual({ before: 0, after: 0 })
  // Rounding of the sizes doesn't count as a hidden tab.
  expect(outOfView({ left: 0.6, right: 215.4 }, tabs)).toEqual({ before: 0, after: 0 })
})

test("a tab that is cut off at all counts as hidden on its side", () => {
  // The third tab can't be seen at all at 390 px, and the second only in part.
  expect(outOfView({ left: 0, right: 110 }, tabs)).toEqual({ before: 0, after: 2 })
  expect(outOfView({ left: 106, right: 216 }, tabs)).toEqual({ before: 2, after: 0 })
  expect(outOfView({ left: 60, right: 170 }, tabs)).toEqual({ before: 1, after: 1 })
})
