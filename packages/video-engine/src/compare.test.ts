import { expect, test } from "vitest"

import { difference } from "./compare.ts"

test("adjacent 32-pixel tiles join, precisely eight levels stays quiet and partial edges stop at the picture", () => {
  const width = 103, height = 50
  const one = { width, height, rgba: new Uint8Array(width * height * 4) }
  const other = { ...one, rgba: one.rgba.slice() }
  // Two neighbouring squares in the top left. A rightmost strip below touches neither.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const lifted = y < 32 && x < 64 ? 16 : y >= 32 && x >= 96 ? 100 : 8
      other.rgba[(y * width + x) * 4 + 3] = lifted
    }
  }
  const { summary, strip } = difference(one, other)
  expect(summary.places).toEqual([
    { x: 0, y: 0, width: 64 / width, height: 32 / height },
    { x: 96 / width, y: 32 / height, width: 7 / width, height: 18 / height },
  ])
  expect(summary.largest).toBe(100 / 255)
  expect(summary.mean).toBeCloseTo((8 + (8 * 64 * 32 + 92 * 7 * 18) / (width * height)) / 255, 7)
  const third = 1 + width * 4 * 2
  expect([...strip.slice(third, third + 4)]).toEqual([64, 64, 64, 255])
  expect([...strip.slice(-4)]).toEqual([255, 255, 255, 255])
})
