const BITS = 8

/** Reads an H.264 unit bit by bit. Its numbers have no fixed length: a small one takes one bit, a larger one 3, 5 and so on. */
export class BitReader {
  readonly #bytes: Uint8Array
  /** The next bit. */
  at = 0

  /** @param bytes Without what guards them: see `unguarded`. */
  constructor(bytes: Uint8Array) {
    this.#bytes = bytes
  }

  bit(): number {
    const byte = this.#bytes[this.at >> 3]
    if (byte === undefined) throw new Error("An H.264 unit ends in the middle of its head")
    const bit = byte >> (BITS - 1 - (this.at & (BITS - 1))) & 1
    this.at += 1
    return bit
  }

  bits(count: number): number {
    let value = 0
    for (let left = count; left > 0; left -= 1) value = value * 2 + this.bit()
    return value
  }

  number(): number {
    let zeros = 0
    while (this.bit() === 0) zeros += 1
    return 2 ** zeros + this.bits(zeros) - 1
  }

  /** A number that can be below zero: 1, -1, 2, -2 and so on. */
  signedNumber(): number {
    const value = this.number()
    return value % 2 === 1 ? (value + 1) / 2 : -value / 2
  }
}

/** The bits from one place up to another, as a text of 0 and 1. */
export function bitsBetween(bytes: Uint8Array, from: number, to: number): string {
  const reader = new BitReader(bytes)
  reader.at = from
  return Array.from({ length: to - from }, () => reader.bit()).join("")
}

/** A number as H.264 writes it. */
export function numberInBits(value: number): string {
  const bits = (value + 1).toString(2)
  return bits.padStart(2 * bits.length - 1, "0")
}

/** @param bits As many as fill whole bytes. */
export function bytesOfBits(bits: string): Buffer {
  return Buffer.from(Array.from({ length: bits.length / BITS }, (_, byte) => Number.parseInt(bits.slice(byte * BITS, (byte + 1) * BITS), 2)))
}

/** No unit may hold what looks like a start code, so a 3 stands after any two zeros that a small byte would follow. This takes them out. */
export function unguarded(bytes: Uint8Array): Buffer {
  const plain: number[] = []
  let zeros = 0
  for (const byte of bytes) {
    if (zeros === 2 && byte === 3) {
      zeros = 0
      continue
    }
    plain.push(byte)
    zeros = byte === 0 ? zeros + 1 : 0
  }
  return Buffer.from(plain)
}

/** Puts them in again. */
export function guarded(bytes: Uint8Array): Buffer {
  const safe: number[] = []
  let zeros = 0
  for (const byte of bytes) {
    if (zeros === 2 && byte <= 3) {
      safe.push(3)
      zeros = 0
    }
    safe.push(byte)
    zeros = byte === 0 ? zeros + 1 : 0
  }
  return Buffer.from(safe)
}

/** How many of the guarded bytes hold the first plain ones. */
export function guardedLength(bytes: Uint8Array, plainCount: number): number {
  let [zeros, plain, at] = [0, 0, 0]
  for (; plain < plainCount; at += 1) {
    if (zeros === 2 && bytes[at] === 3) {
      zeros = 0
      continue
    }
    plain += 1
    zeros = bytes[at] === 0 ? zeros + 1 : 0
  }
  return at
}
