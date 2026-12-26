import { afterEach, beforeEach, expect, test, vi } from "vitest"

import { CHECK_SECONDS, ExportPace, type Paces, type Work } from "./export-pace.ts"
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
  /** They take turns after so many stretches: whatever lies on some of them takes longer to draw. */
  readonly turnsAfter?: number
  /** Which share of that it draws while the sound is made: 0.62 to 0.77 was measured. */
  readonly besideSound?: number
  /** Seconds for a round of the sound. */
  readonly roundS: number
  readonly bytesPerSecond: number
}

/** Makes a film as a computer would. Answers what was said at each second, and how long all of it took. */
function make({ stretches, soundParts, bytes }: Film, { frameRates: [first, second], turnsAfter, besideSound = 0.7, roundS, bytesPerSecond }: Computer) {
  progress = begin({ Pictures: stretches * FRAMES * FRAME, Sound: soundParts, Writing: bytes })
  progress.more("Pictures", stretches * FRAMES * FRAME)
  progress.more("Sound", soundParts)
  progress.more("Writing", bytes)
  let [frames, drawn, heard, written, ms] = [0, 0, 0, 0, 0]
  const said: { readonly atS: number, readonly percentDone: number, readonly secondsLeft: number | null }[] = []
  while (written < bytes || drawn < stretches) {
    vi.advanceTimersByTime(TICK_MS)
    ms += TICK_MS
    // The page and its worker begin first.
    const isFirst = turnsAfter ? Math.floor(drawn / turnsAfter) % 2 === 0 : drawn < stretches / 2
    if (ms > 1_000) frames += (isFirst ? first : second) * (heard < soundParts ? besideSound : 1) * TICK_MS / 1000
    for (; drawn < stretches && frames >= (drawn + 1) * FRAMES; drawn += 1) progress.did("Pictures", FRAMES * FRAME)
    for (; heard < soundParts && ms >= (Math.floor(heard / AT_ONCE) + 1) * roundS * 1000; heard += 1) progress.did("Sound", 1)
    // No further than the pictures and the sound are.
    const next = Math.min(written + bytesPerSecond * TICK_MS / 1000, stretches === 0 ? bytes : bytes * drawn / stretches, bytes * heard / soundParts)
    if (next > written) progress.did("Writing", next - written)
    written = next
    const now = last()
    if (now) said.push({ atS: ms / 1000, ...now })
  }
  return { said, tookS: ms / 1000 + CHECK_SECONDS }
}

test.each<[name: string, film: Film, computer: Computer, fromS: number]>([
  // Twice as slow as the first guess, and then the sound alone, whose pictures are all here.
  ["all of a film", { stretches: 600, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [45, 45], roundS: 9, bytesPerSecond: 140_000_000 }, 10],
  ["only its sound", { stretches: 0, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [45, 45], roundS: 6, bytesPerSecond: 150_000_000 }, 10],
  // Nobody can know these before. The disk's pace shows once the file is all that is left, and the other film's half a minute later.
  ["only its sound, on a slow disk", { stretches: 0, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [45, 45], roundS: 4, bytesPerSecond: 60_000_000 }, 19],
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
  // How fast the disk is shows only where nothing else holds the file up.
  const isSlowDisk = computer.bytesPerSecond < 100_000_000
  expect(pace.secondsOf("Writing", 600_000_000)).toBeCloseTo(isSlowDisk ? 10 : 3, 0)
  expect(Object.keys(remembered ?? {}).toSorted()).toEqual([...film.stretches === 0 ? [] : ["BesideSound", "Pictures"], "Sound", ...isSlowDisk ? ["Writing"] : []])
})

test("how much slower a computer draws beside the sound is known from the export before, so the time left is right from the beginning", async () => {
  const film: Film = { stretches: 300, soundParts: 20, bytes: 1_200_000_000 }
  const computer: Computer = { frameRates: [100, 100], besideSound: 0.55, roundS: 5, bytesPerSecond: 200_000_000 }
  make(film, computer)
  await pace.learn(progress.paces)
  progress.end()
  expect(remembered?.BesideSound).toBeCloseTo(0.55, 1)
  const needed = { Pictures: film.stretches * FRAMES * FRAME, Sound: film.soundParts, Writing: film.bytes }
  told = []
  const { said, tookS } = make(film, computer)
  expect(Math.abs(pace.secondsFor(needed) - tookS)).toBeLessThan(5)
  for (const { atS, secondsLeft } of said.filter(one => one.atS >= 10)) expect(Math.abs((secondsLeft ?? Infinity) - (tookS - atS)), `at ${atS} s`).toBeLessThanOrEqual(Math.max(5, (tookS - atS) / 10))
})

test("pieces of a film that take longer than others don't mislead anybody who asks just after the sound is done", async () => {
  const computer: Computer = { frameRates: [130, 60], turnsAfter: 8, besideSound: 0.6, roundS: 7, bytesPerSecond: 200_000_000 }
  const film: Film = { stretches: 300, soundParts: 20, bytes: 1_200_000_000 }
  make(film, computer)
  await pace.learn(progress.paces)
  progress.end()
  told = []
  const { said, tookS } = make(film, computer)
  for (const { atS, secondsLeft } of said.filter(one => one.atS >= 10)) expect(Math.abs((secondsLeft ?? Infinity) - (tookS - atS)), `at ${atS} s`).toBeLessThanOrEqual(Math.max(5, (tookS - atS) / 5))
})

test("a film that is held up more by its sound than the one before still says its time right, by what the computer did before", async () => {
  const film: Film = { stretches: 500, soundParts: 20, bytes: 1_200_000_000 }
  const computer: Computer = { frameRates: [100, 100], besideSound: 0.75, roundS: 6, bytesPerSecond: 200_000_000 }
  make(film, computer)
  await pace.learn(progress.paces)
  progress.end()
  told = []
  const { said, tookS } = make(film, { ...computer, besideSound: 0.6 })
  for (const { atS, secondsLeft } of said.filter(one => one.atS >= 10)) expect(Math.abs((secondsLeft ?? Infinity) - (tookS - atS)), `at ${atS} s`).toBeLessThanOrEqual(Math.max(5, (tookS - atS) / 5))
})

test("what is made again keeps the share where it was, and a sleep, a wait and a page that is away count for nothing", async () => {
  const stretch = () => progress.did("Pictures", FRAMES * FRAME)
  progress = begin({ Pictures: 100 * FRAMES * FRAME, Sound: 0, Writing: 0 })
  for (let count = 0; count < 50; count += 1) {
    vi.advanceTimersByTime(1_000)
    stretch()
  }
  vi.advanceTimersByTime(1)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 50 + CHECK_SECONDS })
  progress.more("Pictures", 100 * FRAMES * FRAME)
  // Nobody had said before how much there is, so this is all of it, and now ten stretches come on top.
  progress.more("Pictures", 10 * FRAMES * FRAME)
  vi.advanceTimersByTime(999)
  // The next one is nearly done.
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 59 + CHECK_SECONDS })
  stretch()

  progress.sleeps()
  vi.advanceTimersByTime(600_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: null })
  progress.wakes()
  vi.advanceTimersByTime(1_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 58 + CHECK_SECONDS })
  expect(progress.seconds).toBeCloseTo(52)

  // The site shows a page that draws nothing.
  vi.advanceTimersByTime(300_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: null })
  stretch()
  vi.advanceTimersByTime(1_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 57 + CHECK_SECONDS })

  const cleaned = Promise.withResolvers<undefined>()
  const waiting = progress.waitFor(cleaned.promise)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: null })
  cleaned.resolve(undefined)
  await waiting
  vi.advanceTimersByTime(1_000)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 56 + CHECK_SECONDS })
  expect(progress.paces.Pictures).toBeCloseTo(FRAMES * FRAME, -4)
})

test("a few pictures that are there long before the sound say nothing of how fast a film is drawn", async () => {
  make({ stretches: 3, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [100, 100], roundS: 4, bytesPerSecond: 200_000_000 })
  await pace.learn(progress.paces)
  expect(Object.keys(remembered ?? {})).toEqual(["Sound"])
})

test("a file that waits for what is made again says nothing of how fast it is written", () => {
  progress = begin({ Pictures: FRAMES * FRAME, Sound: 0, Writing: 100_000_000 })
  const write = (seconds: number) => {
    for (let second = 0; second < seconds; second += 1) {
      progress.did("Writing", 100_000_000)
      vi.advanceTimersByTime(1_000)
    }
  }
  progress.did("Pictures", FRAMES * FRAME)
  write(2)
  progress.more("Writing", 500_000_000)
  progress.more("Pictures", FRAMES * FRAME)
  progress.more("Pictures", FRAMES * FRAME)
  vi.advanceTimersByTime(60_000)
  progress.did("Writing", 100_000_000)
  expect(progress.paces.Writing).toBeUndefined()
  progress.did("Pictures", 2 * FRAMES * FRAME)
  write(4)
  expect(progress.paces.Writing).toBeCloseTo(100_000_000)
})
