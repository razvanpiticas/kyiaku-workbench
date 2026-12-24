import { expect, test } from "vitest"

import { LINE_UP_RATE, lineUp } from "./line-up.ts"

const signal = new AbortController().signal

/** Numbers between minus one and one that look like chance and are the same in every run. */
function chance(seed: number): () => number {
  let state = seed
  return () => {
    state = state * 48_271 % 2_147_483_647
    return state / 2_147_483_647 * 2 - 1
  }
}

/** Noise that comes and goes four times a second, as syllables do. */
function speech(seconds: number, seed: number): Float64Array {
  const next = chance(seed)
  let loudness = 0
  return Float64Array.from({ length: seconds * LINE_UP_RATE }, (_, at) => {
    if (at % (LINE_UP_RATE / 4) === 0) loudness = Math.max(0, next()) * 6_000
    return next() * loudness
  })
}

function recorded(sound: Float64Array, fromS: number, lengthS: number): Int16Array {
  return Int16Array.from(sound.subarray(fromS * LINE_UP_RATE, (fromS + lengthS) * LINE_UP_RATE))
}

/** The whole sound as a camera hears it: muffled, with an echo and a noise of its own, by a clock that runs faster. */
function filmed(sound: Float64Array, clockPpm: number): Int16Array {
  const next = chance(3)
  const echo = LINE_UP_RATE * 0.05
  let muffled = 0
  return Int16Array.from({ length: Math.floor(sound.length * (1 + clockPpm / 1_000_000)) }, (_, at) => {
    const place = at / (1 + clockPpm / 1_000_000)
    const before = Math.floor(place)
    const heard = (from: number) => (sound[from] ?? 0) * (before + 1 - place) + (sound[from + 1] ?? 0) * (place - before)
    muffled += 0.5 * (heard(before) + 0.4 * heard(before - echo) - muffled)
    return muffled * 0.4 + next() * 100
  })
}

test("a camera that started earlier and whose clock runs faster is found, also beside a recording of 40 seconds", async () => {
  const room = speech(310, 1)
  const camera = filmed(room, 60)
  const long = await lineUp({ recording: recorded(room, 1.84, 300), camera }, signal)
  const short = await lineUp({ recording: recorded(room, 1.84, 40), camera: camera.subarray(0, 45 * LINE_UP_RATE) }, signal)
  if (!long.isLinedUp || !short.isLinedUp) throw new Error("Not lined up")
  expect(Math.abs(long.startsLaterMs + 1840)).toBeLessThanOrEqual(2)
  expect(Math.abs(long.clockPpm - 60)).toBeLessThanOrEqual(3)
  expect(Math.abs(short.startsLaterMs + 1840)).toBeLessThanOrEqual(2)
})

test("files without a common sound, and silent ones, are not lined up", async () => {
  const recording = recorded(speech(120, 1), 0, 120)
  expect(await lineUp({ recording, camera: filmed(speech(125, 2), 0) }, signal)).toEqual({ isLinedUp: false })
  expect(await lineUp({ recording, camera: new Int16Array(recording.length) }, signal)).toEqual({ isLinedUp: false })
})
