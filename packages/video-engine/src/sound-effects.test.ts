import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, test } from "vitest"

import { SoundEffects, soundValueAt, SpeechBand, type SoundEffect } from "./sound-effects.ts"
import { SoundMix, type PlacedSound } from "./sound-mix.ts"

/** Both repositories check the same code and numbers. */
const EFFECTS_SHA_256 = "9f44b8007a07548037a62b6056ec891dd1434262a4b59187592e996e37053e3a"
const CASES_SHA_256 = "058ba46c7e77d6759d67b9d63a65afa921d6aa9df18480104dde522fd9560ff3"
const effects = await readFile(join(import.meta.dirname, "sound-effects.ts"))
const bytes = await readFile(join(import.meta.dirname, "../../../tests/fixtures/sound-effects-v1.json"))
const digest = (file: Buffer) => createHash("sha256").update(file).digest("hex")
type Answer = SoundEffect & { readonly heard: readonly (readonly [number, number])[] }
const cases = JSON.parse(bytes.toString("utf8")) as { answers: Answer[] }

test("the sound effects and their cases match Benevox", () => {
  expect([digest(effects), digest(bytes)]).toEqual([EFFECTS_SHA_256, CASES_SHA_256])
})

test("a run that begins in the middle of a bend keeps the earlier curve", () => {
  const over = [{ atMs: 0, value: 2, bend: 0.6 }, { atMs: 500, value: -7, bend: 0 }]
  const start = 200.25
  const run = { over: over.map(point => ({ ...point, atMs: point.atMs - start })) }
  for (const ms of [0, 40, 100, 299.75, 301]) expect(soundValueAt(run, ms)).toBeCloseTo(soundValueAt({ over }, start + ms), 9)
})

test.each(cases.answers)("$kind gives the expected answer to a single value even across piece boundaries", ({ kind, values, heard }) => {
  const effects = new SoundEffects([{ kind, values }])
  const left = new Float32Array(2_000)
  const right = new Float32Array(left.length)
  left[0] = 1
  for (let at = 0; at < left.length; at += 23) effects.process(left.subarray(at, at + 23), right.subarray(at, at + 23))
  for (const [at, expected] of heard) expect(left[at]).toBeCloseTo(expected, 5)
  expect(right.every(value => value === 0)).toBe(true)
})

test("a jump into an echo hears the same turns and changes as playing from the beginning", () => {
  const chain: SoundEffect[] = [
    { kind: "Gain", values: { db: { over: [{ atMs: 0, value: -18, bend: 0.4 }, { atMs: 1_000, value: -3, bend: 0 }] } } },
    { kind: "Chorus", values: { turnsASecond: 2, depth: 0.6, mix: 0.4 } },
    { kind: "Echo", values: { delayMs: 12, again: 0.2, mix: 0.7 } },
  ]
  const all = new SoundEffects(chain)
  const at = 23_927
  const from = at - all.memory
  const signal = Float32Array.from({ length: 48_000 }, (_, i) => Math.cos(i * Math.PI / 6))
  const jump = signal.slice(from)
  all.process(signal, new Float32Array(signal.length))
  new SoundEffects(chain, from).process(jump, new Float32Array(jump.length))
  const difference = jump.slice(all.memory).map((value, i) => value - (signal[at + i] ?? 0))
  expect(difference.every(value => Math.abs(value) < 0.001)).toBe(true)
})

test("giving way in the speech band keeps the high and low notes and adds up exactly at full volume", () => {
  const left = Float32Array.from({ length: 24_000 }, (_, i) => Math.sin(2 * Math.PI * 1_000 * i / 48_000))
  const right = left.map((_, i) => 0.5 * (Math.sin(2 * Math.PI * 32 * i / 48_000) + Math.sin(2 * Math.PI * 16_000 * i / 48_000)))
  const voice = left.slice()
  const other = right.slice()
  const shares = new Float64Array(left.length).fill(1, 0, 1_000)
  new SpeechBand().process(left, right, shares)
  expect(left.subarray(0, 1_000)).toEqual(voice.subarray(0, 1_000))
  expect(right.subarray(0, 1_000)).toEqual(other.subarray(0, 1_000))
  expect(left.subarray(2_000).every(x => Math.abs(x) < 0.02)).toBe(true)
  expect(right.subarray(2_000).every((x, i) => Math.abs(x - (other[2_000 + i] ?? 0)) < 0.005)).toBe(true)
})

const twice: SoundEffect = { kind: "Gain", values: { db: 6.020599913 } }
const limited: SoundEffect = { kind: "HardLimiter", values: { ceilingDb: 0, releaseMs: 50 } }

test("a sound, its group and the whole run in order, even with separate lookahead", () => {
  const plain: PlacedSound = { fromMs: 0, toMs: 1, fileFromMs: 0, clockPpm: 0, lines: [] }
  const voice: PlacedSound = { ...plain, group: "voices", effects: [twice, limited], lines: [[[0, 0.25]]] }
  const mix = new SoundMix([plain, voice], { groups: { voices: { share: 0.5, effects: [twice, limited] } }, effects: [twice] })
  expect(mix.delay).toBe(480)
  const left = new Float32Array(600)
  const right = left.slice()
  for (let at = 0; at < left.length; at += 73) {
    const piece = { left: left.subarray(at, at + 73), right: right.subarray(at, at + 73) }
    if (!at) {
      mix.add(piece, at, plain, { left: Float32Array.of(0.125), right: Float32Array.of(0), rate: 48_000, first: 0 })
      mix.add(piece, at, voice, { left: Float32Array.of(1), right: Float32Array.of(-0.5), rate: 48_000, first: 0 })
    }
    mix.finish(piece, at)
  }
  expect(left[480]).toBeCloseTo(0.75)
  expect(right[480]).toBeCloseTo(-0.25)
  expect(left.every((x, i) => i === 480 || x === 0)).toBe(true)
})

test("an echo continues after the lane has released its reader", () => {
  const voice: PlacedSound = {
    fromMs: 0, toMs: 1, fileFromMs: 0, clockPpm: 0, lines: [],
    effects: [{ kind: "Echo", values: { delayMs: 3, again: 0.5, mix: 1 } }],
  }
  const mix = new SoundMix([voice])
  const first = { left: new Float32Array(100), right: new Float32Array(100) }
  mix.add(first, 0, voice, { left: Float32Array.of(1), right: Float32Array.of(-0.5), rate: 48_000, first: 0 })
  mix.finish(first, 0)
  const last = { left: new Float32Array(300), right: new Float32Array(300) }
  mix.finish(last, 100)
  expect(last.left[44]).toBe(1)
  expect(last.right[188]).toBe(-0.25)
})
