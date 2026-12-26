/** What a unit of H.264 holds, by its number. Only these matter here. */
export const UNIT = { slice: 1, wholeSlice: 5, sequenceSet: 7, pictureSet: 8 } as const

const KIND_BITS = 31
/** Stands before every unit of a stream. Some encoders write one zero more, which belongs to it. */
const MARK = Buffer.from([0, 0, 1])
/** The first bit of a slice's head says that it begins at the picture's upper left corner. */
const BEGINS = 0x80

export const kindOf = (unit: Uint8Array): number => (unit[0] ?? 0) & KIND_BITS

/** Whether a unit holds pictures. One that needs no other picture is an IDR picture, and everything after it can be shown without what lies before. */
export const isSlice = (unit: Uint8Array): boolean => kindOf(unit) === UNIT.slice || kindOf(unit) === UNIT.wholeSlice

/** Whether a unit is the first slice of a picture. A chip may cut each picture in several. */
export const beginsPicture = (unit: Uint8Array): boolean => isSlice(unit) && ((unit[1] ?? 0) & BEGINS) !== 0

/** Takes a stream of H.264 in pieces that end anywhere, and gives its units without the marks between them. */
export class UnitReader {
  #held: Buffer = Buffer.alloc(0)
  #hasBegun = false

  /** The units that end in this piece. */
  take(piece: Uint8Array): Buffer[] {
    const looked = Math.max(0, this.#held.length - MARK.length)
    const held = this.#held.length === 0 ? Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength) : Buffer.concat([this.#held, piece])
    const units: Buffer[] = []
    let from = 0
    for (let mark = held.indexOf(MARK, looked); mark !== -1; mark = held.indexOf(MARK, mark + MARK.length)) {
      if (this.#hasBegun) units.push(withoutZeros(held.subarray(from, mark)))
      this.#hasBegun = true
      from = mark + MARK.length
    }
    this.#held = held.subarray(from)
    return units
  }

  /** The last unit, once nothing more comes. */
  end(): Buffer[] {
    const last = this.#held
    this.#held = Buffer.alloc(0)
    return this.#hasBegun && last.length > 0 ? [withoutZeros(last)] : []
  }
}

/** The units of a whole stream. */
export function unitsOf(stream: Uint8Array): Buffer[] {
  const reader = new UnitReader()
  return [...reader.take(stream), ...reader.end()]
}

/** No unit ends with a zero, so those at its end belong to the next mark. */
function withoutZeros(unit: Buffer): Buffer {
  let end = unit.length
  while (end > 1 && unit[end - 1] === 0) end -= 1
  return unit.subarray(0, end)
}
