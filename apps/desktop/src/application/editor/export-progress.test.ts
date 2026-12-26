import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { ExportPace, type Paces, type Work } from "./export-pace.ts"
import { ExportProgress } from "./export-progress.ts"

const FRAME = 1920 * 1080
/** Of a stretch, and of the sound at once. */
const [FRAMES, AT_ONCE] = [60, 6]
const TICK_MS = 100

let told: { readonly percentDone: number, readonly secondsLeft: number | null }[]
let remembered: Partial<Paces> | undefined
let pace: ExportPace
let progress: ExportProgress

const begin = (expected: Work) => new ExportProgress({ pace, expected, tell: (percentDone, secondsLeft) => told.push({ percentDone, secondsLeft }) })
const last = () => told.at(-1)
beforeEach(async () => {
  vi.useFakeTimers()
  told = []
  remembered = undefined
  pace = new ExportPace({ soundPartsAtOnce: AT_ONCE, habits: { exportPaces: () => Promise.resolve(remembered), rememberExportPaces: paces => Promise.resolve(void (remembered = paces)) } })
  await pace.open()
})
afterEach(() => {
  progress.end()
  vi.useRealTimers()
})

interface Film {
  readonly stretches: number
  readonly soundParts: number
  readonly bytes: number
}

interface Computer {
  /** Pictures a second in the first half of the film, and in the second. */
  readonly frameRates: readonly [number, number]
  /** Seconds for a round of the sound. */
  readonly roundS: number
  readonly bytesPerSecond: number
}

/** Makes a film as a computer would. Answers what was said at each second, and how long all of it took. */
function make({ stretches, soundParts, bytes }: Film, { frameRates: [first, second], roundS, bytesPerSecond }: Computer) {
  const drawnAtS = (count: number) => 1 + Math.min(count, stretches / 2) * FRAMES / first + Math.max(0, count - stretches / 2) * FRAMES / second
  progress = begin({ Pictures: stretches * FRAMES * FRAME, Sound: soundParts, Writing: bytes })
  progress.more("Pictures", stretches * FRAMES * FRAME)
  progress.more("Sound", soundParts)
  progress.more("Writing", bytes)
  let [drawn, heard, written, ms] = [0, 0, 0, 0]
  const said: { readonly atS: number, readonly percentDone: number, readonly secondsLeft: number | null }[] = []
  while (written < bytes || drawn < stretches) {
    vi.advanceTimersByTime(TICK_MS)
    ms += TICK_MS
    for (; drawn < stretches && ms >= drawnAtS(drawn + 1) * 1000; drawn += 1) progress.did("Pictures", FRAMES * FRAME)
    for (; heard < soundParts && ms >= (Math.floor(heard / AT_ONCE) + 1) * roundS * 1000; heard += 1) progress.did("Sound", 1)
    if (heard === soundParts) {
      // No further than the pictures are.
      const next = Math.min(written + bytesPerSecond * TICK_MS / 1000, stretches === 0 ? bytes : bytes * drawn / stretches)
      if (next > written) progress.did("Writing", next - written)
      written = next
    }
    const now = last()
    if (now) said.push({ atS: ms / 1000, ...now })
  }
  return { said, tookS: ms / 1000 }
}

test.each<[name: string, film: Film, computer: Computer, fromS: number]>([
  // Twice as slow as the first guess, and then the sound alone, whose pictures are all here.
  ["all of a film", { stretches: 600, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [45, 45], roundS: 9, bytesPerSecond: 140_000_000 }, 10],
  ["only its sound", { stretches: 0, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [45, 45], roundS: 6, bytesPerSecond: 150_000_000 }, 10],
  // Nobody can know that before. Half a minute later it is known.
  ["a film whose second half takes longer", { stretches: 600, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [60, 45], roundS: 9, bytesPerSecond: 140_000_000 }, 335],
])("%s: the time left is right within a fifth or 5 seconds once 10 seconds have passed, and the share never goes back", async (_name, film, computer, fromS) => {
  const { said, tookS } = make(film, computer)
  for (const { atS, secondsLeft } of said.filter(one => one.atS >= fromS)) {
    const reallyS = tookS - atS
    expect(Math.abs((secondsLeft ?? Infinity) - reallyS), `at ${atS} s`).toBeLessThanOrEqual(Math.max(5, reallyS / 5) + 0.5)
  }
  expect(said.map(({ percentDone }) => percentDone)).toEqual(said.map(({ percentDone }) => percentDone).toSorted((one, other) => one - other))
  expect(last()?.percentDone).toBe(99)

  // What this one did is what the next one is reckoned with, but for what it had too little of.
  await pace.learn(progress.paces)
  expect(pace.secondsOf("Sound", 6)).toBeCloseTo(computer.roundS, 0)
  expect(pace.secondsOf("Pictures", 450 * FRAME)).toBeCloseTo(film.stretches === 0 ? 5 : tookS / 80, 0)
  expect(Object.keys(remembered ?? {})).toEqual(film.stretches === 0 ? ["Sound", "Writing"] : ["Pictures", "Sound"])
})

test("what is made again keeps the share where it was, and a sleep, a wait and a page that is away count for nothing", async () => {
  const stretch = () => progress.did("Pictures", FRAMES * FRAME)
  progress = begin({ Pictures: 100 * FRAMES * FRAME, Sound: 0, Writing: 0 })
  for (let count = 0; count < 50; count += 1) {
    vi.advanceTimersByTime(1_000)
    stretch()
  }
  vi.advanceTimersByTime(1)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 50 })
  progress.more("Pictures", 100 * FRAMES * FRAME)
  // Nobody had said before how much there is, so this is all of it, and now ten stretches come on top.
  progress.more("Pictures", 10 * FRAMES * FRAME)
  vi.advanceTimersByTime(999)
  // The next one is nearly done.
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 59 })
  stretch()

  progress.sleeps()
  vi.advanceTimersByTime(600_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: null })
  progress.wakes()
  vi.advanceTimersByTime(1_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 58 })
  expect(progress.seconds).toBeCloseTo(52)

  // The site shows a page that draws nothing.
  vi.advanceTimersByTime(300_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: null })
  stretch()
  vi.advanceTimersByTime(1_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 57 })

  const cleaned = Promise.withResolvers<undefined>()
  const waiting = progress.waitFor(cleaned.promise)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: null })
  cleaned.resolve(undefined)
  await waiting
  vi.advanceTimersByTime(1_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 56 })
  expect(progress.paces.Pictures).toBeCloseTo(FRAMES * FRAME, -4)
})
