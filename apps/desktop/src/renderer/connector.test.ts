import { expect, test } from "vitest"

import { consoleLine } from "./connector.ts"

test("the line runs straight when both ends are level, and bends on the divider when they aren't", () => {
  expect(consoleLine({ title: { x: 384.4, y: 416 }, edge: 518, middle: 415.5, scale: 1 })).toBe("M396 415.5H518")
  expect(consoleLine({ title: { x: 384.4, y: 700.2 }, edge: 518, middle: 415.5, scale: 1 })).toBe("M396 700.5H517.5V415.5H518")
})

test("a title as wide as the console still leaves a visible stub", () => {
  expect(consoleLine({ title: { x: 515, y: 100 }, edge: 518, middle: 300.5, scale: 1 })).toBe("M512 100.5H517.5V300.5H518")
})

test.each([
  { scale: 1.25, pixels: 1 },
  { scale: 1.5, pixels: 2 },
  { scale: 1.75, pixels: 2 },
  { scale: 2, pixels: 2 },
])("at a display scale of $scale every part of the line fills $pixels whole pixels of the screen", ({ scale, pixels }) => {
  for (let middle = 300; middle < 305; middle += 0.1) {
    const [, y, divider, end] = /^M512 ([\d.]+)H([\d.]+)V([\d.]+)H518$/.exec(consoleLine({ title: { x: 515, y: 100.3 }, edge: 518, middle, scale })) ?? []
    for (const at of [y, divider, end]) {
      const first = Number(at) * scale - pixels / 2
      expect(first).toBeCloseTo(Math.round(first), 6)
    }
    expect(Math.abs(Number(end) - middle)).toBeLessThanOrEqual(0.5)
  }
})
