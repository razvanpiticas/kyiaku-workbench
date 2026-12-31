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
  /** Which share of that it draws while the sound is made: 0.55 to 0.8 was measured, and less without a video chip. */
  readonly besideSound?: number
  readonly hasChip?: boolean
  /** Seconds for a round of the sound. */
  readonly roundS: number
  readonly bytesPerSecond: number
}

/** Makes a film as a computer would. Answers what was said at each moment, how long all of it took, and when its sound began. */
async function make({ stretches, soundParts, bytes }: Film, { frameRates: [first, second], besideSound = 0.7, hasChip = true, roundS, bytesPerSecond }: Computer) {
  progress = begin({ Pictures: stretches * FRAMES * FRAME, Sound: soundParts, Writing: bytes })
  progress.more("Pictures", stretches * FRAMES * FRAME)
  progress.more("Writing", bytes)
  if (!hasChip) progress.drawsWithoutChip()
  let soundFromMs = Infinity
  void progress.soundMayBegin().then(() => {
    soundFromMs = ms
    progress.more("Sound", soundParts)
  })
  /** The last parts take half a round, however few they are. */
  const roundsUntil = (part: number) => Math.floor(part / AT_ONCE) + Math.max(0.5, Math.min(1, soundParts / AT_ONCE - Math.floor(part / AT_ONCE)))
  let [frames, drawn, heard, written, ms] = [0, 0, 0, 0, 0]
  const said: { readonly atS: number, readonly percentDone: number, readonly secondsLeft: number | null }[] = []
  while (written < bytes || drawn < stretches) {
    await vi.advanceTimersByTimeAsync(TICK_MS)
    ms += TICK_MS
    // The page and its worker begin first.
    if (ms > 1_000) frames += (drawn < stretches / 2 ? first : second) * (ms >= soundFromMs && heard < soundParts ? besideSound : 1) * TICK_MS / 1000
    for (; drawn < stretches && frames >= (drawn + 1) * FRAMES; drawn += 1) progress.did("Pictures", FRAMES * FRAME)
    for (; heard < soundParts && ms - soundFromMs >= roundsUntil(heard) * roundS * 1000; heard += 1) progress.did("Sound", 1)
    // No further than the pictures and the sound are.
    const next = Math.min(written + bytesPerSecond * TICK_MS / 1000, stretches === 0 ? bytes : bytes * drawn / stretches, bytes * heard / soundParts)
    if (next > written) progress.did("Writing", next - written)
    written = next
    const now = last()
    if (now) said.push({ atS: ms / 1000, ...now })
  }
  const tookS = ms / 1000 + CHECK_SECONDS
  /** That it is right within a fifth or 5 seconds, from a second on. */
  const expectHonest = (fromS: number, what = "") => {
    for (const { atS, secondsLeft } of said.filter(one => one.atS >= fromS)) {
      const reallyS = tookS - atS
      expect(Math.abs((secondsLeft ?? Infinity) - reallyS), `${what} at ${atS} s`).toBeLessThanOrEqual(Math.max(5, reallyS / 5) + 0.5)
    }
  }
  return { said, tookS, soundFromMs, expectHonest }
}

test.each<[name: string, fromS: number, film: Film, computer: Computer]>([
  // Twice as slow as the first guess, and then the sound alone, whose pictures are all here.
  ["all of a film", 10, { stretches: 600, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [45, 45], roundS: 9, bytesPerSecond: 140_000_000 }],
  ["only its sound", 10, { stretches: 0, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [45, 45], roundS: 6, bytesPerSecond: 150_000_000 }],
  // Nobody can know these before. The disk's pace shows once the file is all that is left, and the other film's half a minute later.
  ["only its sound, on a slow disk", 18, { stretches: 0, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [45, 45], roundS: 4, bytesPerSecond: 60_000_000 }],
  ["a film whose second half takes longer", 335, { stretches: 600, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [60, 45], roundS: 9, bytesPerSecond: 140_000_000 }],
])("%s: the time left is right within a fifth or 5 seconds from second %i on, and the share never goes back", async (_name, fromS, film, computer) => {
  const { said, tookS, expectHonest } = await make(film, computer)
  expectHonest(fromS)
  expect(said.map(({ percentDone }) => percentDone)).toEqual(said.map(({ percentDone }) => percentDone).toSorted((one, other) => one - other))
  expect(last()?.percentDone).toBe(99)

  // What this one did is what the next one is reckoned with, but for what it had too little of.
  await pace.learn(progress.paces)
  expect(pace.secondsOf("Sound", 6)).toBeCloseTo(computer.roundS, 0)
  expect(pace.secondsOf("Pictures", 450 * FRAME)).toBeCloseTo(film.stretches === 0 ? 5 : tookS / 80, 0)
  // How fast the disk is shows only where nothing else holds the file up.
  const isSlowDisk = computer.bytesPerSecond < 100_000_000
  expect(pace.secondsOf("Writing", 600_000_000)).toBeCloseTo(isSlowDisk ? 10 : 3, 0)
  expect(Object.keys(remembered ?? {}).toSorted()).toEqual([...film.stretches === 0 ? [] : ["Pictures"], "Sound", ...isSlowDisk ? ["Writing"] : []])
})

test("a film's time left is right from second 10 on whatever film was made before it, though each is drawn at a pace of its own and held up otherwise by its sound", async () => {
  // As measured: cuts only and titles with zooms, on two video chips and out of two recordings. The last two without a chip.
  const kinds = ([[122, 0.71, 77], [187, 0.59, 280], [152, 0.55, 77], [145, 0.61, 280], [127, 0.8, 270], [187, 0.6, 440], [62, 0.45, 77, false], [66, 0.5, 280, false]] as const).map(([rate, besideSound, stretches, hasChip = true]): [Film, Computer] =>
    [{ stretches, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [rate, rate], besideSound, hasChip, roundS: 4.5, bytesPerSecond: 250_000_000 }])
  for (const [before, [film, computer]] of kinds.entries()) {
    for (const [now, [next, itsComputer]] of kinds.entries()) {
      // A chip doesn't come and go.
      if (computer.hasChip !== itsComputer.hasChip) continue
      remembered = undefined
      await pace.open()
      await make(film, computer)
      await pace.learn(progress.paces)
      progress.end()
      told = []
      const { expectHonest } = await make(next, itsComputer)
      progress.end()
      told = []
      expectHonest(10, `film ${now} after film ${before}`)
    }
  }
})

test("the sound of a film that is drawn for long begins once its pictures come evenly, and every other at once", async () => {
  const soundFromMs = async (stretches: number, soundParts: number) => {
    const made = await make({ stretches, soundParts, bytes: 1_200_000_000 }, { frameRates: [100, 100], roundS: 5, bytesPerSecond: 250_000_000 })
    progress.end()
    return made.soundFromMs
  }
  // The first ones are there after a second and a half.
  expect(await soundFromMs(60, 20)).toBeCloseTo(4_600, -3)
  expect(await soundFromMs(3, 20)).toBe(0)
  // It would end after the pictures.
  expect(await soundFromMs(60, 60)).toBe(0)

  // Its page draws nothing.
  progress = begin({ Pictures: 100 * FRAMES * FRAME, Sound: 20, Writing: 0 })
  let mayBegin = false
  void progress.soundMayBegin().then(() => { mayBegin = true })
  await vi.advanceTimersByTimeAsync(9_500)
  expect(mayBegin).toBe(false)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(mayBegin).toBe(true)
})

test("a slow scene counts its first finished picture and the sound cannot run ahead of those pictures", () => {
  const part = 640 * 360 * 4
  const expected = { Pictures: 4 * part, Sound: 1, Writing: 1_000_000 }
  progress = new ExportProgress({
    pace, expected,
    // At preview quality the same page took only a few milliseconds.
    sceneSeconds: () => 0,
    tell: (percentDone, secondsLeft) => told.push({ percentDone, secondsLeft }),
  })
  progress.more("Pictures", expected.Pictures)
  progress.more("Sound", expected.Sound)
  vi.advanceTimersByTime(1_500)
  progress.did("Sound", 1)
  vi.advanceTimersByTime(20_000)
  progress.did("Pictures", part)
  expect(last()).toEqual({ percentDone: 25, secondsLeft: 60 + CHECK_SECONDS })
  vi.advanceTimersByTime(20_000)
  progress.did("Pictures", part)
  expect(last()).toEqual({ percentDone: 50, secondsLeft: 40 + CHECK_SECONDS })
  // The next whole-second update here is 9.5 seconds after the last stretch.
  vi.advanceTimersByTime(9_500)
  expect(last()?.secondsLeft).toBe(31 + CHECK_SECONDS)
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
  await make({ stretches: 3, soundParts: 20, bytes: 1_200_000_000 }, { frameRates: [100, 100], roundS: 4, bytesPerSecond: 200_000_000 })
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
