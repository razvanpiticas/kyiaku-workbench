import { expect, test } from "vitest"

import { beginsAnew, cutOut, shownTo, steady, withoutFlash, type Matte } from "../../packages/video-engine/src/cut-out.ts"

const canvas = (red: number, green: number, blue: number, alpha: number[]): Matte => {
  const width = alpha.length
  const channel = (value: number) => Array.from({ length: width }, () => value)
  return { width, height: 1, planes: Float32Array.of(...channel(red), ...channel(green), ...channel(blue)), alpha: Float32Array.from(alpha) }
}

test("the model sees three whole planes from 0 to 1, sampled at the pixel centres", () => {
  const original = { width: 2, height: 1, rgb: Uint8Array.of(255, 0, 0, 0, 255, 0) }
  const exact = shownTo({ width: 2, height: 1 }, original)
  expect([...exact.planes]).toEqual([1, 0, 0, 1, 0, 0])
  expect([...shownTo({ width: 3, height: 1 }, original).planes]).toEqual([1, 0.5, 0, 0, 0.5, 1, 0, 0, 0])
  expect([...shownTo({ width: 1, height: 1 }, original).planes]).toEqual([0.5, 0.5, 0])
})

test("motion points back a quarter as far, occlusion weakens its say, and a cut forgets everything", () => {
  const first = canvas(0, 0, 0, [0, 0, 1, 0, 0])
  const next = canvas(0, 0, 0, [0, 0, 0, 0, 0])
  const occluded = canvas(1, 1, 1, [0, 0, 0, 0, 0])
  const movement = { offsets: Float32Array.of(-0.25, 0), width: 1, height: 1 }
  steady(next, first, movement)
  steady(occluded, first, movement)
  expect(next.alpha[3]).toBeGreaterThan(0.7)
  expect(next.alpha[2]).toBe(0)
  expect(occluded.alpha[3]).toBeLessThan(0.1)
  expect(beginsAnew(first, next)).toBe(false)
  expect(beginsAnew(first, occluded)).toBe(true)
  expect(beginsAnew(first, canvas(0.15, 0.15, 0.15, [1, 1, 1, 1, 1]))).toBe(false)
})

test("only a single flash between agreeing neighbours is replaced", () => {
  const now = Float32Array.of(0, 0.3, 1, 0.9)
  withoutFlash(Float32Array.of(1, 0, 0, 0.95), now, Float32Array.of(0.94, 1, 0, 0.97))
  expect(now[0]).toBeCloseTo(0.97)
  expect(now[1]).toBeCloseTo(0.3)
  expect(now[2]).toBe(0)
  expect(now[3]).toBeCloseTo(0.9)
})

test("a translucent edge borrows the solid person's colour without changing its own alpha", () => {
  const picture = { width: 3, height: 1, rgb: Uint8Array.of(255, 0, 0, 0, 255, 0, 0, 255, 0) }
  const matte = { ...shownTo(picture, picture), alpha: Float32Array.of(1, 0.5, 0) }
  const rgba = cutOut(picture, matte)
  expect([...rgba]).toEqual([255, 0, 0, 255, 191, 64, 0, 128, 0, 255, 0, 0])
  const still = cutOut(picture, { ...matte, alpha: Float32Array.of(1, 0, 0) }, { picture, rgba })
  expect(Math.abs((still[7] ?? 0) - 128)).toBeLessThan(0.1 * 255)
  const moved = { ...picture, rgb: new Uint8Array(9) }
  expect(cutOut(moved, { ...matte, alpha: Float32Array.of(1, 0, 0) }, { picture, rgba })[7]).toBe(0)
})
