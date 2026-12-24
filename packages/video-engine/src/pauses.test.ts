import { describe, expect, test } from "vitest"

import type { HeardWord, RoughWord } from "./listen.ts"
import { LEVEL_MS, levelAt, quietLevel, type Levels } from "./loudness.ts"
import { pausesOf } from "./pauses.ts"
import { atQuietPoints } from "./quiet-points.ts"

const SPEECH = levelAt(-12)

/** What a recording is like where nobody speaks. */
const ROOMS = { "in silence": 0, "with a fan": levelAt(-30) } as const

/** Stretches of a recording, each as loud as it says. */
const recorded = (...stretches: readonly (readonly [ms: number, level: number])[]): Levels =>
  Uint8Array.from(stretches.flatMap(([ms, level]) => Array.from({ length: ms / LEVEL_MS }, () => level)))
const word = (text: string, startMs: number, endMs: number): HeardWord => ({ text, startMs, endMs, sentence: 0 })
const rough = (text: string, startMs: number, endMs: number, lastLetterMs = endMs): RoughWord => ({ ...word(text, startMs, endMs), lastLetterMs })

describe.each(Object.entries(ROOMS))("%s", (_, room) => {
  test("only what is quiet for more than 0.7 s is a pause, and a word in it makes it none", () => {
    // The steps beside a quiet place are partly quiet too, so one of 680 ms may last 700, and no longer.
    const levels = recorded([900, room], [600, SPEECH], [680, room], [600, SPEECH], [1_600, room], [600, SPEECH], [3_000, room])
    expect(pausesOf(levels, quietLevel(levels), [word("One", 900, 1_500), word("two", 2_180, 2_780), word("three.", 4_380, 4_980), word("whispered", 6_000, 6_300)]))
      .toEqual([{ startMs: 0, endMs: 900 }, { startMs: 2_780, endMs: 4_380 }])
  })

  test("a cut of whole words begins and ends in the quiet beside them, however roughly they were heard", () => {
    // Speech from 300 to 900, a gap of 60 ms, speech from 960 to 1,500, a silence, speech from 2,300 to 2,800. Two words share a
    // point in a short gap. A silence belongs to neither.
    const levels = recorded([300, room], [600, SPEECH], [60, room], [540, SPEECH], [800, room], [500, SPEECH], [400, room])
    const words = [rough("Hello", 340, 840), rough("there.", 840, 1_620), rough("Friends", 2_240, 2_830)]
    expect(atQuietPoints(words, levels, { fromMs: 0, toMs: 3_200 }).map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[295, 905], [905, 1_505], [2_295, 2_805]])
  })
})

test("a word begins where its sound does, when the time of the mark before it holds the beginning", () => {
  // "So" to 500, a silence, "uh" from 800 to 1,400. The comma was heard until 1,200.
  const levels = recorded([200, 0], [300, SPEECH], [300, 0], [600, SPEECH], [300, 0])
  const [so, uh] = atQuietPoints([rough("So,", 200, 1_200, 480), rough("uh", 1_200, 1_380)], levels, { fromMs: 0, toMs: 1_700 })
  expect(so?.endMs).toBe(505)
  expect(uh?.startMs).toBe(795)
})

test("words that touch share the quietest point near their edge, and none overlaps another one or is left without time", () => {
  // Nothing is quiet. The softest moment lies at 640, and three words were heard at one time.
  const levels = recorded([640, SPEECH], [10, SPEECH - 30], [1_350, SPEECH])
  const words = atQuietPoints([rough("There", 100, 600), rough("was", 600, 960), rough("a", 960, 960), rough("b", 960, 960), rough("chance", 960, 1_500), rough("then", 1_500, 1_900)], levels, { fromMs: 0, toMs: 2_000 })
  expect(words[0]?.endMs).toBe(645)
  for (const [at, { startMs, endMs }] of words.entries()) {
    expect(endMs - startMs).toBeGreaterThanOrEqual(LEVEL_MS)
    if (at > 0) expect(startMs).toBe(words[at - 1]?.endMs)
  }
})
