import { expect, test } from "vitest"

import { beatsOf } from "./beats.ts"

function clicks(period: (n: number) => number): number[] {
  const rises: number[] = []
  for (let at = 0, n = 0; at < 1_500; n += 1) {
    rises[Math.round(at)] = 1
    at += period(n)
  }
  return Array.from(rises, level => level || 0)
}

test.each([90, 128])("a made click every beat at %i a minute is steady", bpm => {
  const found = beatsOf(clicks(() => 6_000 / bpm))
  expect(found.isSteady).toBe(true)
  expect(found.bpm).toBeCloseTo(bpm, 0)
  expect(found.hits).toEqual(found.atMs)
})

test("slowing clicks and silence have no steady beat", () => {
  expect(beatsOf(clicks(n => 37 + n * 2)).isSteady).toBe(false)
  expect(beatsOf(Array.from({ length: 900 }, () => 0))).toEqual({ atMs: [], hits: [], isSteady: false, bpm: null })
})
