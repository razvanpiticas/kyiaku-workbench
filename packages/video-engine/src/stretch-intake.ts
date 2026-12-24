import { exactRate, type ExactRate } from "./frame-rate.ts"
import type { JobInput } from "./jobs.ts"
import { RunningProgram } from "./running-program.ts"
import type { Tools } from "./tools.ts"

export type StretchJob = JobInput<"stretch">

/** Colours as every player expects them: BT.709, brightness from 16 to 235. */
const COLOUR = ["-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
/** The same, written into H.264 that is already encoded, with the level it really has: a chip may name a higher one, which small players refuse. */
const COLOUR_IN_H264 = "video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:level=auto"
/** What x264 may need for a hard moment, as a share of what it is given on average, and how far it may look for it. */
const PEAK_SHARE = 1.5
const BUFFER_SECONDS = 2
/** A player can start only at a whole picture, so there is one this often. */
const WHOLE_PICTURE_SECONDS = 2
/** NV12 holds a byte for the brightness of each point, and half as much for its colours. */
const BYTES_PER_POINT = 1.5
/** Far more than a page sends at once when it encodes itself. */
const LARGEST_ENCODED_PIECE = 64_000_000

/** The page's end of a stretch: the pieces come here, one after the other. */
export interface PiecePort {
  /** Calls `take` with every piece, and `ended` once the other end closed. */
  hear(take: (piece: unknown) => void, ended: () => void): void
  /** Says that one piece was taken, so another may come. */
  taken(): void
  close(): void
}

/** Writes one stretch of an export, without sound, from the pieces that come through its port, until that is closed. */
export async function writeStretch(job: StretchJob, port: PiecePort, tools: Tools, signal: AbortSignal): Promise<void> {
  const program = new RunningProgram({ file: tools.ffmpeg, args: argumentsOf(job), folder: tools.folder }, signal)
  const ended = Promise.withResolvers<undefined>()
  let turn = Promise.resolve()
  port.hear(piece => {
    turn = turn.then(async () => {
      await program.give(checked(piece, job))
      port.taken()
    })
    turn.catch(ended.reject)
  }, () => ended.resolve(undefined))
  try {
    await Promise.race([ended.promise, program.ended.then(() => { throw new Error("ffmpeg ended before the stretch did") })])
    await turn
    await program.finish()
  } finally {
    port.close()
    await program.stop()
  }
}

function checked(piece: unknown, { pictures: { width, height }, comesAs }: StretchJob): Uint8Array {
  if (!(piece instanceof Uint8Array)) throw new Error("A piece of a stretch is no bytes")
  const isFit = comesAs.kind === "Encoded" ? piece.length <= LARGEST_ENCODED_PIECE : piece.length === width * height * BYTES_PER_POINT
  if (!isFit) throw new Error(`A piece of a stretch has ${piece.length} bytes`)
  return piece
}

function argumentsOf({ file, pictures, comesAs }: StretchJob): string[] {
  const rate = exactRate(pictures.frameRate)
  const every = `${rate.pictures}/${rate.seconds}`
  const quiet = ["-hide_banner", "-loglevel", "error", "-y"]
  if (comesAs.kind === "Encoded") return [...quiet, "-f", "h264", "-r", every, "-i", "pipe:0", "-c", "copy", "-bsf:v", timedAt(rate), file]
  const size = `${pictures.width}x${pictures.height}`
  return [...quiet, "-f", "rawvideo", "-pix_fmt", "nv12", "-video_size", size, "-framerate", every, ...COLOUR, "-i", "pipe:0", ...x264(comesAs.bitsPerSecond, pictures.frameRate), file]
}

/** The encoder for every computer: it needs no video chip. */
function x264(bitsPerSecond: number, frameRate: number): string[] {
  return [
    "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "high", "-g", String(Math.round(WHOLE_PICTURE_SECONDS * frameRate)),
    "-b:v", String(bitsPerSecond), "-maxrate", String(bitsPerSecond * PEAK_SHARE), "-bufsize", String(bitsPerSecond * BUFFER_SECONDS),
  ]
}

/**
 * A chip may write another frame rate into its H.264 than the film has. `-r` keeps ffmpeg from believing it for the times.
 * This puts the right one into the stream, and gives the last picture its length, or the next stretch would come too late.
 * That every picture lasts as long isn't written: ffmpeg refuses to add it to a stream that said otherwise.
 */
function timedAt({ pictures, seconds }: ExactRate): string {
  return `h264_metadata=${COLOUR_IN_H264}:tick_rate=${pictures * 2}/${seconds},setts=duration=${seconds}/(${pictures}*TB)`
}
