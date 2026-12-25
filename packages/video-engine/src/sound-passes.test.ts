import { expect, test } from "vitest"

import { fadesOf, soundPasses, type FilmSound } from "./sound-passes.ts"

const heard = (path: string, track: number, startMs: number, endMs: number, atMs: number, clockPpm = 0): FilmSound =>
  ({ path, kind: "Recording", track, fromMs: atMs, toMs: atMs + endMs - startMs, fileFromMs: startMs, clockPpm, lines: [] })

test("a sound is read once for as long as the film goes forwards in it, and again where it goes back or on to another one", () => {
  const lane = [
    heard("a", 0, 0, 1000, 0), heard("a", 0, 3000, 4000, 1000), heard("a", 0, 1500, 2000, 2000), heard("a", 0, 5000, 6000, 2500),
    heard("b", 0, 0, 1000, 3500), heard("a", 0, 7000, 8000, 4500), heard("a", 1, 9000, 9500, 5500),
    // A clock that runs faster has played more of its file than the film has lasted.
    heard("c", 0, 0, 100_000, 6000, 60), heard("c", 0, 100_000, 100_500, 106_000, 60),
  ]
  expect(soundPasses(lane).map(({ path, track, sounds }) => [path, track, sounds.map(({ fileFromMs }) => fileFromMs)])).toEqual([
    ["a", 0, [0, 3000]], ["a", 0, [1500, 5000]], ["b", 0, [0]], ["a", 0, [7000]], ["a", 1, [9000]], ["c", 0, [0]], ["c", 0, [100_000]],
  ])
})

test("a sound without lines of its own comes in and goes out over ten milliseconds", () => {
  expect(fadesOf(5000, 5100)).toEqual([[5000, 0], [5010, 1], [5090, 1], [5100, 0]])
  // Too short to reach its full loudness.
  expect(fadesOf(0, 8)).toEqual([[0, 0], [4, 0.4], [4, 0.4], [8, 0]])
})
