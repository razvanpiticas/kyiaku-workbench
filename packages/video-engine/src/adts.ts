/** What stands before every piece of sound in the simplest wrapping of AAC. */
const HEAD_BYTES = 7
const MARK = 0xff

/** How many values of each side one piece of AAC holds. */
export const AAC_VALUES = 1024

/** The pieces of AAC in what ffmpeg wrote as ADTS, each with its head. */
export function piecesOf(adts: Buffer): Buffer[] {
  const pieces: Buffer[] = []
  for (let at = 0; at < adts.length;) {
    if (adts[at] !== MARK || at + HEAD_BYTES > adts.length) throw new Error("A sound is no AAC")
    // Its length takes 13 bits, from the last two of the fourth byte on.
    const length = adts.readUInt32BE(at + 3) >> 13 & 0x1fff
    if (length <= HEAD_BYTES || at + length > adts.length) throw new Error("A sound breaks off")
    pieces.push(adts.subarray(at, at + length))
    at += length
  }
  return pieces
}

/** The same without what stands before each. */
export function framesOf(adts: Buffer): Buffer[] {
  return piecesOf(adts).map(piece => piece.subarray(HEAD_BYTES))
}
