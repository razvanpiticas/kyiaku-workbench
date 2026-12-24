import { expect, test } from "vitest"

import { partsOf } from "./parts.ts"

test("the first part is about a minute long, the others five, and each ends in the longest quiet place before that", () => {
  const quiet = [{ startMs: 45_000, endMs: 45_400 }, { startMs: 52_000, endMs: 54_000 }, { startMs: 59_000, endMs: 59_300 }, { startMs: 700_000, endMs: 701_000 }]
  expect(partsOf(720_000, quiet)).toEqual([
    { part: 0, fromMs: 0, toMs: 53_000, isLast: false },
    { part: 1, fromMs: 53_000, toMs: 353_000, isLast: false },
    { part: 2, fromMs: 353_000, toMs: 653_000, isLast: false },
    { part: 3, fromMs: 653_000, toMs: 720_000, isLast: true },
  ])
  expect(partsOf(70_000, [])).toEqual([{ part: 0, fromMs: 0, toMs: 70_000, isLast: true }])
})
