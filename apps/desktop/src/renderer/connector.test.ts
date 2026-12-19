import { expect, test } from "vitest"

import { consoleLine } from "./connector.ts"

test("the line runs straight when both ends are level, and bends on the divider when they aren't", () => {
  expect(consoleLine({ title: { x: 384.4, y: 416 }, edge: 518, middle: 415.5 })).toBe("M396 415.5H518")
  expect(consoleLine({ title: { x: 384.4, y: 700.2 }, edge: 518, middle: 415.5 })).toBe("M396 700.5H517.5V415.5H518")
})

test("a title as wide as the console still leaves a visible stub", () => {
  expect(consoleLine({ title: { x: 515, y: 100 }, edge: 518, middle: 300.5 })).toBe("M512 100.5H517.5V300.5H518")
})
