import { expect, test } from "vitest"

import { Bands, ROW_SIZE } from "./bands.ts"

test.each([[80, 1], [1_000, 2], [9_000, 3]])("a tone of %i Hz is in its band even with opposite phases", (hz, band) => {
  const bands = new Bands()
  const rows: Float32Array[] = []
  const keep = (row: Float32Array) => rows.push(row)
  const both = Float32Array.from({ length: 48_000 }, (_, i) => (i % 2 ? -1 : 1) * Math.sin(Math.floor(i / 2) * 2 * Math.PI * hz / 48_000))
  for (let at = 0; at < both.length; at += 218) bands.take(both.subarray(at, at + 218), keep)
  bands.finish(keep)
  expect(rows).toHaveLength(50)
  expect(rows[20]).toHaveLength(ROW_SIZE)
  expect(rows[20]?.[band]).toBeCloseTo(Math.SQRT1_2, 2)
  const notes = rows[20]?.slice(4) ?? new Float32Array()
  const highest = notes.indexOf(Math.max(...notes))
  expect(Math.abs(highest - 64 * Math.log(hz / 30) / Math.log(16_000 / 30))).toBeLessThan(2)
})
