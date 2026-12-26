import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { expect, test } from "vitest"

import { BitReader, guarded, numberInBits, unguarded } from "./h264-bits.ts"
import { COPIED_ENCODERS, FilmSets, StretchSets } from "./h264-sets.ts"
import { saysFullRange } from "./h264-sps.ts"
import { isSlice, kindOf, UNIT, UnitReader, unitsOf } from "./h264-units.ts"

/** Three grey pictures of each encoder. All call their sets number 0. */
const GREY = {
  x264: "AAAAAWdkAA2s2UFBn58BEAAAAwAQAAADA8DxQplgAAAAAAFo74/LAAAAAWWIhAAv//p/D8V/YX2UGqmUZ3fOHwAn/gYP8vsAABHP8Gv4qBr963QoBGQAANYPz7aKKVcaB6EAAAAAAUGaIhiE//3xAACXgAAAAAABAZ5BRCf/AAQ9",
  nvenc: "AAAAAWdNQBWWUoKDPz4CIAAAfQAAHUwcAAAGGoAAA9CQXeUR8cJZYAAAAAFo648gAAAAAQYAB4DFwQAV+UCAAAAAAQYBBAAAEBCAAAAAAWW4BAAO//72rvzcVKlw6svdmo+XQkuX7EGD60AALlWX10RT0LoG2AAKcQ20UEhpThWbaLjjZycjtV1wEfkWwg/NVn0EIicDRIQAAAABBgEEAAIYEIAAAAABYeAgmQ7//oywAA+4AAAAAQYBBAAECBCAAAAAAWGoEBeIZ/8ABDw=",
  quickSync: "AAAAASdkAA2sLsFBn58BEAAAAwAQAAADA8naHCk4AAAAASjuvLAAAAABBgABwAEBBIAAAAEliIBAG//3bvP4nyTZnTenhI/gmIeMqGZ/wAALJQcfdFvq8NoO0ABDSmJzUmpu5IwgAAAAAQYBAQSAAAABIZoCg/8AACygAAAAAQYBAQSAAAABAZ4EUR3/AFBA",
  /** As phones write it: a simple profile, and every picture in four slices. */
  openH264: "AAAAAWdCwBSMaBQZefAQHhEI1AAAAAFozjyAAAAAAWW4AAQV5MUZOTk5OTk5OTk5OTk5OTk5OTk5OuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuvAAAAAFlAouAAEFeTFGTk5OTk5OTk5OTk5OTk5OTk5OTrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrwAAAAAFlAULgABBXkxRk5OTk5OTk5OTk5OTk5OTk5OTk666666666666666666668AAAAAFlAZLgABBXkxRk5OTk5OTk5OTk5OTk5OTk5OTk/j//D3FAAEEPe7777777777777777778AAAAAWHgAH5BXgUYAAAAAWECjgAH5BXgUYAAAAABYQFDgAH5BXgpgAAAAAFhAZOAAfkFeCmAAAAAAWHgAL5At4PYAAAAAWEHuAAvkC3g9gAAAAFhA84AC+QLeCmAAAAAAWEBQ4AC+QLeBRg=",
}
/** What Workbench's own page made on a video chip. */
const chip = await readFile(join(import.meta.dirname, "..", "..", "..", "tests", "fixtures", "chip-stretch.h264"))
const streams = [...Object.values(GREY).map(text => Buffer.from(text, "base64")), chip]

/** The numbers in the head of a slice: its place, its kind, and the set that it goes by. And all bits behind them. */
function sliceOf(unit: Buffer): { readonly numbers: readonly number[], readonly rest: string } {
  const plain = unguarded(unit.subarray(1))
  const reader = new BitReader(plain)
  const numbers = [reader.number(), reader.number(), reader.number()]
  return { numbers, rest: [...plain].map(byte => byte.toString(2).padStart(8, "0")).join("").slice(reader.at) }
}
/** What a picture set calls itself, and the sequence set that it names. */
function pictureSet(unit: Buffer): readonly [own: number, sequence: number] {
  const reader = new BitReader(unguarded(unit.subarray(1)))
  return [reader.number(), reader.number()]
}
function sequenceNumber(unit: Buffer): number {
  const reader = new BitReader(unguarded(unit.subarray(1)))
  reader.at = 24
  return reader.number()
}
const setsIn = (units: readonly Buffer[]) => ({ sequence: units.find(unit => kindOf(unit) === UNIT.sequenceSet) ?? Buffer.alloc(0), picture: units.find(unit => kindOf(unit) === UNIT.pictureSet) ?? Buffer.alloc(0) })

test("the sets of every encoder get numbers of their own, and each picture goes by those of its own encoder", () => {
  const film = new FilmSets()
  // The first encoder comes once more at the end, with the sets that the film knows.
  const stretches = [...streams, ...streams.slice(0, 1)].map(stream => {
    const [units, sets] = [unitsOf(stream), new StretchSets(film)]
    return { units, kept: units.flatMap(unit => sets.take(unit) ?? []) }
  })
  const { sequence, picture } = film.all
  expect([film.count, sequence.map(sequenceNumber)]).toEqual([5, [0, 1, 2, 3, 4]])
  expect(new Set(picture.map(unit => pictureSet(unit)[0])).size).toBe(5)

  for (const [place, { units, kept }] of stretches.entries()) {
    const slices = units.filter(isSlice)
    expect(kept).toHaveLength(slices.length)
    const own = setsIn(units)
    for (const [at, slice] of slices.entries()) {
      const [before, after] = [sliceOf(slice), sliceOf(kept[at] ?? slice)]
      expect(after.numbers.slice(0, 2)).toEqual(before.numbers.slice(0, 2))
      // A slice is a whole byte longer at most, and nothing behind its head is another.
      expect(after.rest).toBe(before.rest)
      const set = picture.find(unit => pictureSet(unit)[0] === after.numbers[2]) ?? Buffer.alloc(0)
      const described = sequence.find(unit => sequenceNumber(unit) === pictureSet(set)[1]) ?? Buffer.alloc(0)
      // Without their numbers they are those that this encoder wrote.
      expect([described.subarray(0, 4), saysFullRange(described)]).toEqual([own.sequence.subarray(0, 4), false])
      expect(set.length - own.picture.length, `the picture set of stretch ${place}`).toBeLessThanOrEqual(2)
    }
  }
})

test("one film takes the sets of 18 encoders that call theirs number 0, so of the recordings that it copies from too", () => {
  const { sequence, picture } = setsIn(unitsOf(chip))
  const film = new FilmSets()
  // Another level makes another encoder.
  const added = (level: number) => film.numberOf(Buffer.concat([sequence.subarray(0, 3), Buffer.from([level]), sequence.subarray(4)]), picture)
  const numbers = Array.from({ length: 18 }, (_, encoder) => added(encoder + 10))
  expect(numbers).toEqual([0, ...Array.from({ length: 16 }, (_, place) => place + 15), 255])
  expect(added(10)).toBe(0)
  expect(() => added(28)).toThrow("more encoders")
  expect(COPIED_ENCODERS).toBeLessThan(18)
})

test("no slice looks like a start code after it got another number, whatever its first bytes are", () => {
  const film = new FilmSets()
  const [{ sequence, picture }, other] = [setsIn(unitsOf(streams[0] ?? chip)), setsIn(unitsOf(chip))]
  // Number 0 is taken.
  film.numberOf(other.sequence, other.picture)
  let seed = 7
  const random = (below: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % below
  for (let round = 0; round < 500; round += 1) {
    // Mostly zeros and small bytes, as no encoder writes them.
    const body = Buffer.from(Array.from({ length: 1 + random(40) }, () => random(3) > 0 ? 0 : random(5)))
    const head = Number.parseInt(`${numberInBits(0)}${numberInBits(random(3))}${numberInBits(0)}`.padEnd(8, "0"), 2)
    const slice = Buffer.concat([Buffer.from([0x65]), guarded(Buffer.concat([Buffer.from([head]), body, Buffer.from([0x80])]))])
    const sets = new StretchSets(film)
    for (const unit of [sequence, picture]) sets.take(unit)
    const kept = sets.take(slice) ?? slice
    expect(kept.length).toBeGreaterThan(slice.length)
    expect(sliceOf(kept).rest).toBe(sliceOf(slice).rest)
    for (let at = 2; at < kept.length; at += 1) expect(kept[at - 2] === 0 && kept[at - 1] === 0 && (kept[at] ?? 0) <= 2).toBe(false)
  }
})

test("a stream gives the same units in whatever pieces it comes", () => {
  const units = unitsOf(chip)
  for (const size of [1_000, 4_097, 100_000]) {
    const reader = new UnitReader()
    const pieces = Array.from({ length: Math.ceil(chip.length / size) }, (_, piece) => chip.subarray(piece * size, (piece + 1) * size))
    expect(Buffer.concat([...pieces.flatMap(piece => reader.take(piece)), ...reader.end()]).equals(Buffer.concat(units))).toBe(true)
  }
})
