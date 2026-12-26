import { BitReader, unguarded } from "./h264-bits.ts"

/** Profiles that say more about their colours and may bring tables of their own. */
const LARGER_PROFILES: ReadonlySet<number> = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135])
/** Every point has colours of its own, which brings four tables more. */
const FULL_CHROMA = 3
const TABLES = { usual: 8, fullChroma: 12, small: 6, smallLength: 16, largeLength: 64 }
/** The shape of a point is written out. */
const OWN_SHAPE = 255

/**
 * Whether the set that describes the pictures of an encoder says that their brightness goes from 0 to 255. Everything else
 * goes from 16 to 235, and is that when nothing is said.
 *
 * @param set A whole sequence parameter set (ITU-T H.264, 7.3.2.1.1 and E.1.1).
 */
export function saysFullRange(set: Uint8Array): boolean {
  const reader = new BitReader(unguarded(set.subarray(1)))
  const profile = reader.bits(8)
  reader.bits(16)
  reader.number()
  if (LARGER_PROFILES.has(profile)) skipColourDepth(reader)
  skipOrder(reader)
  reader.number()
  reader.bit()
  reader.number()
  reader.number()
  // Of pictures that come in halves it says more.
  if (reader.bit() === 0) reader.bit()
  reader.bit()
  if (reader.bit() === 1) for (let side = 0; side < 4; side += 1) reader.number()
  if (reader.bit() === 0) return false
  if (reader.bit() === 1 && reader.bits(8) === OWN_SHAPE) reader.bits(32)
  if (reader.bit() === 1) reader.bit()
  if (reader.bit() === 0) return false
  reader.bits(3)
  return reader.bit() === 1
}

function skipColourDepth(reader: BitReader): void {
  const chroma = reader.number()
  if (chroma === FULL_CHROMA) reader.bit()
  reader.number()
  reader.number()
  reader.bit()
  if (reader.bit() === 0) return
  const tables = chroma === FULL_CHROMA ? TABLES.fullChroma : TABLES.usual
  for (let table = 0; table < tables; table += 1) if (reader.bit() === 1) skipTable(reader, table < TABLES.small ? TABLES.smallLength : TABLES.largeLength)
}

/** Each value is written as the way from the one before. The rest repeats the last one once that way leads to 0. */
function skipTable(reader: BitReader, length: number): void {
  let last = 8
  for (let at = 0; at < length; at += 1) {
    last = (last + reader.signedNumber() + 256) % 256
    if (last === 0) return
  }
}

/** How the pictures say in which order they are shown. */
function skipOrder(reader: BitReader): void {
  reader.number()
  const kind = reader.number()
  if (kind === 0) reader.number()
  if (kind !== 1) return
  reader.bit()
  reader.signedNumber()
  reader.signedNumber()
  for (let left = reader.number(); left > 0; left -= 1) reader.signedNumber()
}
