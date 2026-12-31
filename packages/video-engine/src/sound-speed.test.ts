import { expect, test } from "vitest"

import { msOfFile, playAtSpeed } from "./sound-speed.ts"

const RATE = 48_000

test("the engine integrates speed bends and changes direction where the picture does", () => {
  const section = [{ atMs: 0, percent: 0, bend: 1 / 3 }, { atMs: 900, percent: 100, bend: 0 }]
  expect(msOfFile(section, 900)).toBeCloseTo(600)
  expect(msOfFile(section, 1_000)).toBeCloseTo(700)
  expect(msOfFile([{ ...section[0], atMs: 0, percent: 0, bend: -1 / 3 }, { atMs: 900, percent: 100, bend: 0 }], 900)).toBeCloseTo(300)
  expect(msOfFile([{ atMs: 500, percent: -100, bend: 0 }], 1_000)).toBe(-1_000)
})

test.each([[10, 0, 440], [50, 0, 440], [200, 0, 440], [1000, 0, 440], [100, 12, 880], [-100, 0, 440], [0, 0, 0]])("at %i percent and %i semitones, a tone has its right pitch and time", async (percent, semitones, expected) => {
  const left: number[] = []
  const read = async (first: number, length: number, backwards: boolean) => {
    const input = new Float32Array(length * 2)
    for (let i = 0; i < length; i += 1) {
      const t = (first + (backwards ? length - 1 - i : i)) / RATE
      input[2 * i] = 0.3 * Math.sin(2 * Math.PI * 440 * t)
    }
    return input
  }
  await playAtSpeed({ speed: [{ atMs: 0, percent, bend: 0 }], semitones, lengthMs: 1_007 }, read, async pairs => {
    for (let i = 0; i < pairs.length; i += 2) left.push(pairs[i] ?? 0)
  }, new AbortController().signal)
  expect(left.length).toBe(48 * 1_007)
  const middle = left.slice(12_000, 36_000)
  const crossings = middle.filter((sample, i) => sample > 0 && (middle[i - 1] ?? 0) <= 0).length
  expect(Math.abs(2 * crossings - expected)).toBeLessThan(5)
  if (percent === 0) expect(left.every(sample => sample === 0)).toBe(true)
})

const MARK_MS = 503
const START_MS = 1_000
const VALUES_PER_MS = RATE / 1_000
const CLICK_WIDTH_MS = 2
const TOLERANCE_MS = 5

test.each([10, 1000, -100, 100])("a short click survives at %i percent, at the same time as the picture", async percent => {
  const centre = (START_MS + MARK_MS * percent / 100) * VALUES_PER_MS
  const read = async (first: number, count: number, backwards: boolean) => {
    const input = new Float32Array(count * 2)
    for (let i = 0; i < count; i += 1) {
      const offset = first + (backwards ? count - 1 - i : i) - centre
      input[2 * i] = Math.exp(-((offset / (CLICK_WIDTH_MS * VALUES_PER_MS)) ** 2)) * Math.cos(2 * Math.PI * 440 * offset / RATE)
    }
    return input
  }
  let values = 0, energy = 0, weighted = 0
  await playAtSpeed({ clipFromMs: START_MS, speed: [{ atMs: 0, percent, bend: 0 }], semitones: 0, lengthMs: 1_000 }, read, async pairs => {
    for (let i = 0; i < pairs.length; i += 2) {
      const power = (pairs[i] ?? 0) ** 2
      energy += power
      weighted += power * values
      values += 1
    }
  }, new AbortController().signal)
  expect(values).toBe(RATE)
  expect(energy).toBeGreaterThan(0.01)
  expect(Math.abs(weighted / energy / VALUES_PER_MS - MARK_MS)).toBeLessThan(TOLERANCE_MS)
})
