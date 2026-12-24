import type { ExportOrder } from "@workbench/contracts"

/** What a second of 1080p at 30 pictures takes. Benevox's page names the size of a file by the same rule before it is made. */
const BYTES_PER_SECOND_AT_1080 = 650_000
const HEIGHT_OF_THAT = 1080
const FRAME_RATE_OF_THAT = 30
/** What the sound takes, at most. */
const SOUND_BITS_PER_SECOND = 192_000
/** A video chip takes up to 8 of 100 more than it is told to. */
const CHIPS_SHARE = 1.1
const BITS_PER_BYTE = 8
/** The size of a film is known only once it is made. */
const SPARE_SHARE = 1.05

/** About how large the finished file gets. A tall picture counts by its width. */
export function expectedBytes({ width, height, frameRate, frames }: Pick<ExportOrder, "width" | "height" | "frameRate" | "frames">): number {
  return Math.round(BYTES_PER_SECOND_AT_1080 * (Math.min(width, height) / HEIGHT_OF_THAT) ** 2 * (frameRate / FRAME_RATE_OF_THAT) * (frames / frameRate))
}

/** How large a film can get in which every picture is full of movement: as much as the encoder gives it at most. */
export function largestBytes(order: Pick<ExportOrder, "width" | "height" | "frameRate" | "frames" | "bitsPerSecond">): number {
  return Math.max(expectedBytes(order), Math.round((order.bitsPerSecond * CHIPS_SHARE + SOUND_BITS_PER_SECOND) / BITS_PER_BYTE * (order.frames / order.frameRate)))
}

interface Room {
  /** Free where the stretches are kept until they are joined. */
  readonly ownBytes: number
  /** Free where the finished file goes. */
  readonly targetBytes: number
  readonly isSameDisk: boolean
}

/** How many bytes are missing for an export: it needs its size twice, once for its stretches and once for the file. */
export function missingBytes(fileBytes: number, { ownBytes, targetBytes, isSameDisk }: Room): number {
  const each = fileBytes * SPARE_SHARE
  return Math.ceil(Math.max(0, isSameDisk ? 2 * each - targetBytes : Math.max(each - ownBytes, each - targetBytes)))
}
