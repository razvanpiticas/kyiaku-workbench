import type { NumberedSets } from "./h264-sets.ts"
import type { ExactRate } from "./frame-rate.ts"

/**
 * FLV is the simplest wrapping that ffmpeg reads through a pipe and in which every picture and every piece of sound has its own
 * time. A film goes to ffmpeg in it, and no file of the founder is ever one.
 */

const SOUND = 8
export const VIDEO = 9
/** What stands before the bytes of a tag, and behind them. */
export const TAG_HEAD = 11
export const NUMBER_BYTES = 4
/** The kind of encoding, and what a tag holds of it: a head, or a picture or a piece of sound. */
const AVC = 7
const [WHOLE_PICTURE, OTHER_PICTURE] = [0x10 | AVC, 0x20 | AVC]
const AAC_IN_STEREO = 0xaf
export const HEAD = 0
const DATA = 1
/** AAC with its usual tools, 48,000 values a second, two channels. */
const SOUND_HEAD = Buffer.from([0x11, 0x90])
/** From this profile on, a head also says how the colours are kept: 4:2:0 in 8 bits, and no further sets. */
const HIGH_PROFILE = 100
const HIGH_TAIL = [0xfd, 0xf8, 0xf8, 0]
/** Where the sets begin in what describes the pictures, and which bits of the byte before each list say how many it has. */
const [SETS_AT, MOST_SEQUENCE_SETS, MOST_PICTURE_SETS] = [5, 0x1f, 0xff]
/** An FLV has no times below 0, and a film begins before its first picture is shown: with a little sound, and with up to 16 pictures that are decoded ahead. */
export const FLV_STARTS_AT_MS = 20_000
const MS_PER_SECOND = 1000

/** The beginning of a film with pictures and sound. */
export const FLV_BEGIN = Buffer.from([0x46, 0x4c, 0x56, 1, 5, 0, 0, 0, 9, 0, 0, 0, 0])

/** When a picture stands in it. It counts in whole milliseconds, which no frame rate fits, so ffmpeg is told to put each on its exact place again. */
export const flvTimeOf = (picture: number, { pictures, seconds }: ExactRate): number => FLV_STARTS_AT_MS + Math.round(picture * MS_PER_SECOND * seconds / pictures)

/** What stands before the first picture. @param described What `describedIn` says of the sets of every encoder. */
export function videoHead(described: Buffer): Buffer[] {
  return tag(VIDEO, FLV_STARTS_AT_MS, [Buffer.from([WHOLE_PICTURE, HEAD, 0, 0, 0]), described])
}

/** What stands before the first piece of sound. */
export function soundHead(): Buffer[] {
  return tag(SOUND, FLV_STARTS_AT_MS, [Buffer.from([AAC_IN_STEREO, HEAD]), SOUND_HEAD])
}

/** @param atMs When it is decoded. @param laterMs How much later it is shown. @param isWhole Whether it needs no other picture. */
export function pictureTag(units: readonly Buffer[], atMs: number, laterMs: number, isWhole: boolean): Buffer[] {
  return tag(VIDEO, atMs, [Buffer.from([isWhole ? WHOLE_PICTURE : OTHER_PICTURE, DATA]), inBytes(laterMs, 3), ...units.flatMap(unit => [inBytes(unit.length, NUMBER_BYTES), unit])])
}

export function soundTag(frame: Buffer, atMs: number): Buffer[] {
  return tag(SOUND, atMs, [Buffer.from([AAC_IN_STEREO, DATA]), frame])
}

/** In pieces: a film is so large that each copy of its bytes takes its time. */
function tag(kind: number, atMs: number, parts: readonly Buffer[]): Buffer[] {
  const size = parts.reduce((sum, { length }) => sum + length, 0)
  // The highest byte of a time stands behind the other three.
  const head = Buffer.concat([Buffer.from([kind]), inBytes(size, 3), inBytes(atMs % 2 ** 24, 3), inBytes(Math.floor(atMs / 2 ** 24), 1), Buffer.alloc(3)])
  return [head, ...parts, inBytes(TAG_HEAD + size, NUMBER_BYTES)]
}

/** What an MP4 says of its H.264 before the first picture (ISO/IEC 14496-15, 5.3.3.1). Its profile and level hold for all sets, so they are those of the most demanding one. */
export function describedIn({ sequence, picture }: NumberedSets): Buffer {
  const highest = (at: number) => Math.max(...sequence.map(set => set[at] ?? 0))
  const listed = (sets: readonly Buffer[]) => sets.flatMap(set => [inBytes(set.length, 2), set])
  const profile = highest(1)
  const compatible = sequence.reduce((all, set) => all & (set[2] ?? 0), 0xff)
  return Buffer.concat([
    Buffer.from([1, profile, compatible, highest(3), 0xff, 0xe0 | sequence.length]), ...listed(sequence),
    Buffer.from([picture.length]), ...listed(picture), Buffer.from(profile >= HIGH_PROFILE ? HIGH_TAIL : []),
  ])
}

/** The sets out of what `describedIn`, an encoder or ffmpeg says. */
export function setsDescribedIn(described: Buffer): NumberedSets {
  const sequence = listAt(described, SETS_AT, MOST_SEQUENCE_SETS)
  return { sequence: sequence.sets, picture: listAt(described, sequence.end, MOST_PICTURE_SETS).sets }
}

/** Sets behind their count, each behind its length. */
function listAt(described: Buffer, at: number, countBits: number): { readonly sets: readonly Buffer[], readonly end: number } {
  const sets: Buffer[] = []
  let end = at + 1
  for (let left = (described[at] ?? 0) & countBits; left > 0; left -= 1) {
    const from = end + 2
    end = from + described.readUInt16BE(end)
    sets.push(described.subarray(from, end))
  }
  return { sets, end }
}

function inBytes(value: number, count: number): Buffer {
  const bytes = Buffer.alloc(count)
  bytes.writeUIntBE(value, 0, count)
  return bytes
}
