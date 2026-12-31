import { encodingOf, FILE_ENCODINGS, type ExportOrder } from "@workbench/contracts"

/** What a second of 1080p at 30 pictures takes, with its sound. Benevox's page names the sizes that aren't chosen by the same rule. */
const BYTES_PER_SECOND_AT_1080 = FILE_ENCODINGS.Mp4.bytesPerSecond
const HEIGHT_OF_THAT = 1080
const FRAME_RATE_OF_THAT = 30
const BITS_PER_BYTE = 8
/** What a second of the sound takes, at most. */
const SOUND_BYTES_PER_SECOND = 192_000 / BITS_PER_BYTE
/** A video chip takes up to 8 of 100 more than it is told to. */
const CHIPS_SHARE = 1.1
/** The size of what is still to be made is known only once it is made. */
const SPARE_SHARE = 1.05

type Format = Pick<ExportOrder, "width" | "height" | "frameRate" | "frames" | "bitsPerSecond" | "isHdr" | "isFullColour" | "kind">

/** What of a film is here from before, and what isn't. */
export interface Making {
  /** How many bytes of the file are here, as kept parts or in a recording that they are copied from. */
  readonly keptBytes: number
  /** How many of the film's pictures aren't. */
  readonly missingFrames: number
  /** How many are drawn for them: the same ones twice in a film are drawn once. */
  readonly framesToDraw: number
  /** Which share of its sound is made. */
  readonly soundShare: number
}

export interface ExportSizes {
  readonly fileBytes: number
  /** What the parts take that aren't here yet. */
  readonly partsBytes: number
}

/** About how large everything gets that an export writes. */
export function expectedSizes(format: Format, making: Making): ExportSizes {
  if (encodingOf(format) !== "Mp4") return joinedSizes(format, making)
  return sizesOf(format, making, expectedBytesEach(format))
}

/** How large it can get when every new picture is full of movement: as much as the encoder gives it at most. */
export function largestSizes(format: Format, making: Making): ExportSizes {
  if (encodingOf(format) !== "Mp4") return joinedSizes(format, making)
  return sizesOf(format, making, Math.max(expectedBytesEach(format), format.bitsPerSecond * CHIPS_SHARE / BITS_PER_BYTE / format.frameRate))
}

/** When the pictures are joined, both their stretches and the finished movie need room. */
function joinedSizes(format: Format, { framesToDraw, keptBytes, missingFrames, soundShare }: Making): ExportSizes {
  const { bytesPerSecond, sound } = FILE_ENCODINGS[encodingOf(format)]
  const each = bytesPerSecond / FRAME_RATE_OF_THAT * format.width * format.height / (1920 * HEIGHT_OF_THAT)
  const soundBytes = sound ? 48_000 * 3 * 2 * soundShare * format.frames / format.frameRate : 0
  const fileBytes = Math.round(keptBytes + each * missingFrames)
  const partsBytes = Math.round(Math.max(each * framesToDraw, soundBytes))
  return { fileBytes, partsBytes }
}

/** What one picture takes. A tall one counts by its width. */
function expectedBytesEach({ width, height, frameRate }: Format): number {
  const bytesPerSecond = BYTES_PER_SECOND_AT_1080 * (Math.min(width, height) / HEIGHT_OF_THAT) ** 2 * (frameRate / FRAME_RATE_OF_THAT)
  return Math.max(0, bytesPerSecond - SOUND_BYTES_PER_SECOND) / frameRate
}

function sizesOf({ frames, frameRate }: Format, { keptBytes, missingFrames, framesToDraw, soundShare }: Making, bytesEach: number): ExportSizes {
  const soundBytes = SOUND_BYTES_PER_SECOND * frames / frameRate
  return { fileBytes: Math.round(keptBytes + missingFrames * bytesEach + soundBytes), partsBytes: Math.round(framesToDraw * bytesEach + soundShare * soundBytes) }
}

interface Disks {
  /** Free where the parts are kept. */
  readonly ownBytes: number
  /** Free where the finished file goes. */
  readonly targetBytes: number
  readonly isSameDisk: boolean
  /** What the kept parts take that this film doesn't need. */
  readonly givingWayBytes: number
}

export interface Room {
  /** What the export needs in the folder of the file, and what is free there with what gives way. */
  readonly neededBytes: number
  readonly freeBytes: number
  /** What is missing on either disk even then. */
  readonly missingBytes: number
  /** How much of the kept parts has to go. */
  readonly bytesToFree: number
}

/** The room for an export: the file in the founder's folder, and its new parts beside the kept ones. On one disk that adds up. */
export function roomFor({ fileBytes, partsBytes }: ExportSizes, { ownBytes, targetBytes, isSameDisk, givingWayBytes }: Disks): Room {
  const [file, parts] = [Math.ceil(fileBytes * SPARE_SHARE), Math.ceil(partsBytes * SPARE_SHARE)]
  const neededBytes = isSameDisk ? file + parts : file
  const [toMakeHere, elsewhere] = isSameDisk ? [neededBytes - targetBytes, 0] : [parts - ownBytes, file - targetBytes]
  return {
    neededBytes, freeBytes: targetBytes + (isSameDisk ? givingWayBytes : 0),
    missingBytes: Math.max(0, toMakeHere - givingWayBytes, elsewhere), bytesToFree: Math.max(0, toMakeHere),
  }
}
