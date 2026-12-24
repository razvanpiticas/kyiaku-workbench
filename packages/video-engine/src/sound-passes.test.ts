import { expect, test } from "vitest"

import { fadeAt, heardStretches, soundPasses } from "./sound-passes.ts"

const stretch = (path: string, track: number, startMs: number, endMs: number, atMs: number) => ({ path, track, startMs, endMs, atMs })

test("every sound that is heard in a stretch is read with it, and one that was switched off isn't named at all", () => {
  // Computer sound is switched off in the second recording, so the page orders its microphone alone.
  const heard = heardStretches([stretch("a", 1, 0, 4000, 0), stretch("a", 0, 0, 4000, 0), stretch("b", 0, 500, 900, 4000)])
  expect(heard).toEqual([
    { path: "a", tracks: [0, 1], startMs: 0, endMs: 4000, atMs: 0 },
    { path: "b", tracks: [0], startMs: 500, endMs: 900, atMs: 4000 },
  ])
})

test("a recording is read once for as long as the film goes forwards in it, and again where it goes back", () => {
  const film = heardStretches([
    stretch("a", 0, 0, 1000, 0), stretch("a", 0, 3000, 4000, 1000), stretch("a", 0, 1500, 2000, 2000), stretch("a", 0, 5000, 6000, 2500),
    stretch("b", 0, 0, 1000, 3500), stretch("a", 0, 7000, 8000, 4500),
  ].toReversed())
  expect(soundPasses(film).map(({ path, stretches }) => [path, stretches.map(({ startMs }) => startMs)])).toEqual([
    ["a", [0, 3000]], ["a", [1500, 5000]], ["b", [0]], ["a", [7000]],
  ])
})

test("a stretch comes in and goes out over ten milliseconds, to the sample", () => {
  const SAMPLES_PER_MS = 48
  const heard = Array.from({ length: 100 * SAMPLES_PER_MS }, (_, sample) => fadeAt(sample / SAMPLES_PER_MS, 100))
  expect(heard[0]).toBe(0)
  expect(heard[5 * SAMPLES_PER_MS]).toBeCloseTo(0.5)
  expect(heard.findIndex(share => share === 1)).toBe(10 * SAMPLES_PER_MS)
  expect(heard.findLastIndex(share => share === 1)).toBe(90 * SAMPLES_PER_MS)
  expect(heard.at(-1)).toBeCloseTo(1 / (10 * SAMPLES_PER_MS))
  // Too short to reach its full loudness.
  expect(fadeAt(4, 8)).toBe(0.4)
})
