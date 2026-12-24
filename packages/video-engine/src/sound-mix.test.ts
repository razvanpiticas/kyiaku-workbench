import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, test } from "vitest"

import { addSound, lanesOf, Limiter, LIMITER_DELAY, neededOf, type FileValues, type PlacedSound, type Sides } from "./sound-mix.ts"

/** The same in Benevox, which keeps both files too. Whoever changes one changes both. */
const MIXER_SHA_256 = "38662ac9fb5535b4fb0230fae30830c78ac20d17b92fbdb800d4c50934fd669b"
const CASES_SHA_256 = "d79b0cdd87109d3da79c42efb9b76714d8eca926938ae2245a97d7d6a2774b1f"

type Heard = readonly [value: number, left: number, right: number]
interface MadeFile {
  readonly rate: number
  readonly hz: number
  readonly left: number
  readonly right: number
}
interface Cases {
  readonly lanes: readonly { readonly name: string, readonly sounds: readonly (readonly [fromMs: number, toMs: number])[], readonly lanes: readonly (readonly number[])[] }[]
  readonly mixes: readonly { readonly name: string, readonly fromMs: number, readonly lengthMs: number, readonly sounds: readonly (PlacedSound & { readonly file: MadeFile })[], readonly heard: readonly Heard[] }[]
  readonly limits: readonly { readonly name: string, readonly values: readonly (readonly [count: number, left: number, right: number])[], readonly heard: readonly Heard[] }[]
}

const VALUES_PER_MS = 48
const HIGHEST = 10 ** (-1.5 / 20)
/** A film is mixed in pieces, and where one ends may not be heard. */
const PIECES = [1, 47, 480, 239, 1_000]

const mixer = await readFile(join(import.meta.dirname, "sound-mix.ts"))
const bytes = await readFile(join(import.meta.dirname, "..", "..", "..", "tests", "fixtures", "sound-mix-v1.json"))
const cases = JSON.parse(bytes.toString("utf8")) as Cases

const digestOf = (file: Buffer) => createHash("sha256").update(file).digest("hex")
const silence = (length: number): Sides => ({ left: new Float32Array(length), right: new Float32Array(length) })

/** What a reader gives of a file that holds one even wave. */
function read({ rate, hz, left, right }: MadeFile, [first, until]: readonly [number, number]): FileValues {
  const wave = Float32Array.from({ length: until - first }, (_, value) => first + value < 0 ? 0 : Math.cos(2 * Math.PI * hz * (first + value) / rate))
  return { first, rate, left: wave.map(value => left * value), right: wave.map(value => right * value) }
}

function inPieces(whole: Sides, work: (piece: Sides, at: number) => void): void {
  for (let at = 0, turn = 0; at < whole.left.length; turn += 1) {
    const until = at + (PIECES[turn % PIECES.length] ?? 1)
    work({ left: whole.left.subarray(at, until), right: whole.right.subarray(at, until) }, at)
    at = until
  }
}

function expectHeard({ left, right }: Sides, heard: readonly Heard[], first = 0): void {
  for (const [value, ...sides] of heard) {
    for (const [side, wanted] of [[left, sides[0]], [right, sides[1]]] as const) expect(Math.abs((side[value - first] ?? Number.NaN) - wanted), `value ${value}`).toBeLessThan(0.0002)
  }
}

test("the mixer and its cases are the ones that Benevox keeps", () => {
  expect([digestOf(mixer), digestOf(bytes)]).toEqual([MIXER_SHA_256, CASES_SHA_256])
})

test.each(cases.lanes)("$name", ({ sounds, lanes }) => {
  const found = lanesOf(sounds.map(([fromMs, toMs], index) => ({ fromMs, toMs, index })))
  expect(found.map(lane => lane.map(({ index }) => index))).toEqual(lanes)
})

test.each(cases.mixes)("$name", ({ fromMs, lengthMs, sounds, heard }) => {
  const mix = silence(lengthMs * VALUES_PER_MS)
  const first = fromMs * VALUES_PER_MS
  inPieces(mix, (piece, at) => {
    for (const { file, ...sound } of sounds) addSound(piece, first + at, sound, read(file, neededOf(sound, first + at, piece.left.length, file.rate)))
  })
  expectHeard(mix, heard, first)
})

test.each(cases.limits)("$name", ({ values, heard }) => {
  const length = values.reduce((sum, [count]) => sum + count, 0)
  const film = silence(length + LIMITER_DELAY)
  let at = 0
  for (const [count, left, right] of values) {
    film.left.fill(left, at, at + count)
    film.right.fill(right, at, at + count)
    at += count
  }
  const limiter = new Limiter()
  inPieces(film, ({ left, right }) => limiter.take(left, right))
  const finished = { left: film.left.subarray(LIMITER_DELAY), right: film.right.subarray(LIMITER_DELAY) }
  expectHeard(finished, heard)
  expect(Math.max(...[...finished.left, ...finished.right].map(Math.abs))).toBeLessThanOrEqual(HIGHEST)
})
