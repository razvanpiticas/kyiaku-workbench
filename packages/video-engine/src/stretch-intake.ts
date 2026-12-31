import { createHash } from "node:crypto"
import { open, rm, type FileHandle } from "node:fs/promises"

import { encodingOf } from "@workbench/contracts"

import { joinedEncoder, pictureBytes } from "./export-kinds.ts"
import { exactRate } from "./frame-rate.ts"
import { saysFullRange } from "./h264-sps.ts"
import { beginsPicture, kindOf, looksAhead, UNIT, UnitReader } from "./h264-units.ts"
import { HdrLight } from "./hdr-light.ts"
import type { JobInput, WrittenPart } from "./jobs.ts"
import { RunningProgram } from "./running-program.ts"
import type { Tools } from "./tools.ts"

export type StretchJob = JobInput<"stretch">

/** Colours as every player expects them: BT.709, brightness from 16 to 235. */
const COLOUR = ["-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]
/** What x264 may need for a hard moment, as a share of what it is given on average, and how far it may look for it. */
const PEAK_SHARE = 1.5
const BUFFER_SECONDS = 2
/** A player can start only at a whole picture, so there is one this often. */
const WHOLE_PICTURE_SECONDS = 2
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

/** Writes one stretch from the pieces that come through its port. One that breaks off leaves no file. */
export async function writeStretch(job: StretchJob, port: PiecePort, tools: Tools, signal: AbortSignal): Promise<WrittenPart> {
  const file = await StretchFile.open(job)
  try {
    if (job.comesAs.kind === "Encoded") await hearAll(port, job, piece => file.take(piece), signal)
    else await encode(job, port, file, tools, signal)
    const written = await file.finish()
    await file.close()
    return written
  } catch (error) {
    await file.close()
    await rm(job.file, { force: true })
    throw error
  } finally {
    port.close()
  }
}

/** Checks a stretch while it is written. For H.264 the count is of whole pictures found among the units. */
class StretchFile {
  readonly #file: FileHandle
  readonly #expected: number
  readonly #units: UnitReader | undefined
  readonly #light: HdrLight | undefined
  readonly #hash = createHash("sha256")
  #bytes = 0
  #pictures = 0

  private constructor(file: FileHandle, { frames, pictures }: StretchJob) {
    this.#file = file
    this.#expected = frames
    this.#units = encodingOf(pictures) === "Mp4" ? new UnitReader() : undefined
    this.#light = pictures.isHdr ? new HdrLight() : undefined
  }

  static async open(job: StretchJob): Promise<StretchFile> {
    if (job.comesAs.kind === "Encoded" && encodingOf(job.pictures) !== "Mp4") throw new Error("This file needs whole pictures")
    return new StretchFile(await open(job.file, "w"), job)
  }

  picture(piece: Uint8Array, { width, height }: StretchJob["pictures"]): void {
    if (!this.#units) this.#pictures += 1
    this.#light?.see(piece, width, height)
  }

  async take(piece: Uint8Array): Promise<void> {
    if (this.#units) for (const unit of this.#units.take(piece)) this.#look(unit)
    this.#hash.update(piece)
    this.#bytes += piece.length
    await this.#file.writeFile(piece)
  }

  /** Rejects when it isn't what a film can take. */
  async finish(): Promise<WrittenPart> {
    if (this.#units) for (const unit of this.#units.end()) this.#look(unit)
    if (this.#pictures !== this.#expected) throw new Error(`A stretch has ${this.#pictures} pictures in place of ${this.#expected}`)
    return { bytes: this.#bytes, sha256: this.#hash.digest("hex"), ...this.#light && { light: this.#light.values } }
  }

  async close(): Promise<void> {
    await this.#file.close()
  }

  #look(unit: Buffer): void {
    // Beside pictures from 16 to 235 it would jump in Windows and in VLC, whatever is written over it.
    if (kindOf(unit) === UNIT.sequenceSet && saysFullRange(unit)) throw new Error("The pictures of a stretch go from 0 to 255 in their brightness")
    if (!beginsPicture(unit)) return
    if (this.#pictures === 0 && kindOf(unit) !== UNIT.wholeSlice) throw new Error("A stretch doesn't begin with a whole picture")
    // A film shows the pictures of a stretch in the order they lie there, and may leave out the last ones.
    if (looksAhead(unit)) throw new Error("A picture of a stretch waits for a later one")
    this.#pictures += 1
  }
}

/** Has the encoder make the stretch out of whole pictures. */
async function encode(job: StretchJob, port: PiecePort, file: StretchFile, tools: Tools, signal: AbortSignal): Promise<void> {
  const program = new RunningProgram({ file: tools.ffmpeg, args: argumentsOf(job), folder: tools.folder, givesWay: job.comesAs.kind === "Pictures" && job.comesAs.givesWay === true }, signal)
  try {
    const written = (async () => { for await (const piece of program.outputInPieces()) await file.take(piece) })()
    // Whoever waits for the program hears of a fault first.
    written.catch(() => undefined)
    await Promise.race([hearAll(port, job, piece => {
      file.picture(piece, job.pictures)
      return program.give(piece)
    }, signal), written.then(() => program.ended).then(() => { throw new Error("ffmpeg ended before the stretch did") })])
    await program.finish()
    await written
  } finally {
    await program.stop()
  }
}

/** Resolves once every piece was taken and the page closed its end. */
async function hearAll(port: PiecePort, job: StretchJob, take: (piece: Uint8Array) => Promise<void>, signal: AbortSignal): Promise<void> {
  const ended = Promise.withResolvers<undefined>()
  const abort = () => ended.reject(signal.reason)
  signal.throwIfAborted()
  signal.addEventListener("abort", abort, { once: true })
  let turn = Promise.resolve()
  port.hear(piece => {
    turn = turn.then(async () => {
      await take(checked(piece, job))
      port.taken()
    })
    turn.catch(ended.reject)
  }, () => ended.resolve(undefined))
  try {
    await ended.promise
    await turn
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

function checked(piece: unknown, { pictures, comesAs }: StretchJob): Uint8Array {
  if (!(piece instanceof Uint8Array)) throw new Error("A piece of a stretch is no bytes")
  const isFit = comesAs.kind === "Encoded" ? piece.length <= LARGEST_ENCODED_PIECE : piece.length === pictureBytes(pictures)
  if (!isFit) throw new Error(`A piece of a stretch has ${piece.length} bytes`)
  return piece
}

/** The encoder for every computer: it needs no video chip. No picture waits for a later one (`-bf 0`), so a film can leave out the last ones. */
function argumentsOf({ pictures, comesAs }: StretchJob): string[] {
  if (comesAs.kind !== "Pictures") throw new Error("Only whole pictures have to be encoded")
  const kind = encodingOf(pictures)
  if (kind !== "Mp4") return joinedEncoder(kind, pictures)
  const { width, height, frameRate } = pictures
  const { bitsPerSecond } = comesAs
  const rate = exactRate(frameRate)
  return [
    "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "nv12", "-video_size", `${width}x${height}`, "-framerate", `${rate.pictures}/${rate.seconds}`, ...COLOUR, "-i", "pipe:0",
    "-c:v", "libx264", "-preset", "veryfast", "-profile:v", "high", "-bf", "0", "-g", String(Math.round(WHOLE_PICTURE_SECONDS * frameRate)),
    "-b:v", String(bitsPerSecond), "-maxrate", String(bitsPerSecond * PEAK_SHARE), "-bufsize", String(bitsPerSecond * BUFFER_SECONDS), "-f", "h264", "pipe:1",
  ]
}
