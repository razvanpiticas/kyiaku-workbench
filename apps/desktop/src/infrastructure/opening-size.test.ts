import { expect, test } from "vitest"

import { openingSize } from "./opening-size.ts"

test("The window opens at most of the screen's height, never as wide as a very wide screen, and never smaller than 1440 by 900", () => {
  expect(openingSize({ width: 6144, height: 1680 })).toEqual({ width: 2285, height: 1428 })
  expect(openingSize({ width: 2560, height: 1392 })).toEqual({ width: 1893, height: 1183 })
  expect(openingSize({ width: 1920, height: 1032 })).toEqual({ width: 1440, height: 900 })
})
