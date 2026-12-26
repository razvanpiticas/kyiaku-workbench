import { expect, test } from "vitest"

import { soundPasses, type FilmSound } from "./sound-passes.ts"

const heard = (path: string, track: number, startMs: number, endMs: number, atMs: number, clockPpm = 0): FilmSound =>
  ({ path, kind: "Recording", track, fromMs: atMs, toMs: atMs + endMs - startMs, fileFromMs: startMs, clockPpm, lines: [], reading: { times: [], stereo: "" } })

test("a sound is read once for as long as the film goes forwards in it, and again where it goes back, far ahead, or on to another one", () => {
  const lane = [
    heard("a", 0, 0, 1000, 0), heard("a", 0, 3000, 4000, 1000), heard("a", 0, 1500, 2000, 2000), heard("a", 0, 5000, 6000, 2500),
    heard("b", 0, 0, 1000, 3500), heard("a", 0, 7000, 8000, 4500), heard("a", 1, 9000, 9500, 5500),
    // A clock that runs faster has played more of its file than the film has lasted.
    heard("c", 0, 0, 100_000, 6000, 60), heard("c", 0, 100_000, 100_500, 106_000, 60),
    // Half a minute that nobody hears is read over, and more isn't.
    heard("c", 0, 130_500, 131_000, 106_500), heard("c", 0, 161_001, 162_000, 107_000),
  ]
  expect(soundPasses(lane).map(({ path, track, sounds }) => [path, track, sounds.map(({ fileFromMs }) => fileFromMs)])).toEqual([
    ["a", 0, [0, 3000]], ["a", 0, [1500, 5000]], ["b", 0, [0]], ["a", 0, [7000]], ["a", 1, [9000]], ["c", 0, [0]], ["c", 0, [100_000, 130_500]], ["c", 0, [161_001]],
  ])
})
