import { BitReader, bitsBetween, bytesOfBits, guarded, guardedLength, numberInBits, unguarded } from "./h264-bits.ts"
import { isSlice, kindOf, UNIT } from "./h264-units.ts"

/** Where the number of a sequence set stands, in bits behind the unit's first byte. */
const SEQUENCE_NUMBER_AT = 24
/** The head of an MP4 counts the sequence sets in five bits. */
const MOST_SEQUENCE_SETS = 31
const MOST_PICTURE_SET = 255
/**
 * So many encoders fit into one film when all of them call their picture set number 0, as nearly every one does. The data of a
 * slice begins at a whole byte, so another number in its head has to be as long as the old one, or whole bytes longer: beside 0
 * itself those are the 16 from 15 on, and 255. Encoders with the same sets, such as one recording program, count once.
 */
const MOST_ENCODERS = 18
/** What draws a film needs some of them itself: the video chip, a second one, x264, and one of them once more with other settings. */
const DRAWING_ENCODERS = 4
/** From so many recordings with different sets a film may copy. The others are drawn. */
export const COPIED_ENCODERS = MOST_ENCODERS - DRAWING_ENCODERS
/** More than the head of a slice takes up to the number of its set, and the first byte behind it that isn't 0. */
const HEAD_BYTES = 64
const BITS = 8
const NO_ROOM = "The pictures of a film come from more encoders than the head of a file can describe"

/** Both kinds of sets, as the head of a file names them. */
export interface NumberedSets {
  readonly sequence: readonly Buffer[]
  readonly picture: readonly Buffer[]
}

interface Numbered {
  readonly number: number
  readonly unit: Buffer
}

/**
 * The sets of all encoders whose pictures lie in one film. An encoder describes its pictures in two sets, and nearly every one
 * calls its own number 0, so a player would read the pictures of one by the sets of another. Here every pair that differs gets
 * numbers of its own, so that all of them can stand in the file's one head.
 */
export class FilmSets {
  readonly #sequence = new Map<string, Numbered>()
  /** By both sets of a pair. */
  readonly #picture = new Map<string, Numbered>()

  /** How many pairs there are. */
  get count(): number {
    return this.#picture.size
  }

  get all(): NumberedSets {
    const inOrder = (sets: ReadonlyMap<string, Numbered>) => [...sets.values()].toSorted((one, other) => one.number - other.number).map(({ unit }) => unit)
    return { sequence: inOrder(this.#sequence), picture: inOrder(this.#picture) }
  }

  /** The number that the picture set of a pair has in this film. The same pair always gets the same one. */
  numberOf(sequence: Buffer, picture: Buffer): number {
    const pair = `${sequence.toString("latin1")}|${picture.toString("latin1")}`
    const known = this.#picture.get(pair)
    if (known) return known.number
    const own = this.#numbered(sequence)
    const number = this.#freeLike(new BitReader(unguarded(picture.subarray(1))).number())
    const renumbered = withNumber(picture, 0, number)
    this.#picture.set(pair, { number, unit: withNumber(renumbered, numberInBits(number).length, own.number) })
    return number
  }

  #numbered(sequence: Buffer): Numbered {
    const key = sequence.toString("latin1")
    const known = this.#sequence.get(key)
    if (known) return known
    const number = this.#sequence.size
    if (number === MOST_SEQUENCE_SETS) throw new Error(NO_ROOM)
    const numbered = { number, unit: withNumber(sequence, SEQUENCE_NUMBER_AT, number) }
    this.#sequence.set(key, numbered)
    return numbered
  }

  /** One that is as long as the old one, or whole bytes longer. */
  #freeLike(old: number): number {
    const taken = new Set([...this.#picture.values()].map(({ number }) => number))
    for (let number = 0; number <= MOST_PICTURE_SET; number += 1) {
      const longer = numberInBits(number).length - numberInBits(old).length
      if (!taken.has(number) && longer >= 0 && longer % BITS === 0) return number
    }
    throw new Error(NO_ROOM)
  }
}

/** Passes on the pictures of one stretch, unit by unit, each pointing at the film's sets. */
export class StretchSets {
  readonly #film: FilmSets
  readonly #sequence = new Map<number, Buffer>()
  readonly #picture = new Map<number, Buffer>()
  /** What the film calls a picture set of this stretch. */
  readonly #numbers = new Map<number, number>()

  constructor(film: FilmSets) {
    this.#film = film
  }

  /** A slice as the film holds it. Nothing for all else, which the film doesn't need: sets, which stand in its head, fillers, and an encoder's notes. */
  take(unit: Buffer): Buffer | undefined {
    const kind = kindOf(unit)
    if (kind === UNIT.sequenceSet || kind === UNIT.pictureSet) {
      const reader = new BitReader(unguarded(unit.subarray(1)))
      if (kind === UNIT.sequenceSet) reader.at = SEQUENCE_NUMBER_AT
      const sets = kind === UNIT.sequenceSet ? this.#sequence : this.#picture
      sets.set(reader.number(), Buffer.from(unit))
      this.#numbers.clear()
    }
    if (!isSlice(unit)) return undefined
    const head = unguarded(unit.subarray(1, HEAD_BYTES))
    const reader = new BitReader(head)
    // Before it stand the slice's place in the picture, and its kind.
    reader.number()
    reader.number()
    const at = reader.at
    const old = reader.number()
    const number = this.#numbers.get(old) ?? this.#numberOf(old)
    this.#numbers.set(old, number)
    return number === old ? unit : pointingAt(unit, head, { at, end: reader.at, number })
  }

  #numberOf(old: number): number {
    const picture = this.#picture.get(old)
    if (!picture) throw new Error("A picture came before the sets that describe it")
    const reader = new BitReader(unguarded(picture.subarray(1)))
    reader.number()
    const sequence = this.#sequence.get(reader.number())
    if (!sequence) throw new Error("A picture came before the sets that describe it")
    return this.#film.numberOf(sequence, picture)
  }
}

/** A slice with another number in its head. Everything behind it moves by whole bytes, or not at all, and is copied as it is. */
function pointingAt(unit: Buffer, head: Buffer, { at, end, number }: { readonly at: number, readonly end: number, readonly number: number }): Buffer {
  const changedBytes = Math.ceil(end / BITS)
  const changed = bytesOfBits(`${bitsBetween(head, 0, at)}${numberInBits(number)}${bitsBetween(head, end, changedBytes * BITS)}`)
  // What guards a byte depends on the two before it, so behind the first one that isn't 0 all stays guarded as it was.
  const settled = head.findIndex((byte, place) => place >= changedBytes && byte !== 0) + 1
  if (settled === 0) throw new Error("The head of a slice is longer than an encoder writes it")
  return Buffer.concat([unit.subarray(0, 1), guarded(Buffer.concat([changed, head.subarray(changedBytes, settled)])), unit.subarray(1 + guardedLength(unit.subarray(1), settled))])
}

/** A set with another number at a place. What follows moves by any number of bits, up to the 1 that closes the set. */
function withNumber(set: Buffer, at: number, number: number): Buffer {
  const plain = unguarded(set.subarray(1))
  const reader = new BitReader(plain)
  reader.at = at
  reader.number()
  const all = bitsBetween(plain, 0, plain.length * BITS)
  const bits = `${all.slice(0, at)}${numberInBits(number)}${all.slice(reader.at, all.lastIndexOf("1"))}1`
  return Buffer.concat([set.subarray(0, 1), guarded(bytesOfBits(bits.padEnd(Math.ceil(bits.length / BITS) * BITS, "0")))])
}
