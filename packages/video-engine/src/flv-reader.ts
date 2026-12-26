import { BrokenRecording } from "./broken-recording.ts"
import { FLV_BEGIN, HEAD, NUMBER_BYTES, TAG_HEAD, VIDEO } from "./flv.ts"
import { opened, seekTo } from "./open-recording.ts"
import { RunningProgram } from "./running-program.ts"
import type { Tools } from "./tools.ts"

const MS_PER_SECOND = 1000
/** FLV counts whole milliseconds, which is too coarse to find a picture by its moment. So each of them stands for a twentieth. The largest time is then that of the 29th hour. */
const STEPS_IN_A_MS = 20
/** An FLV has no times below 0, and the pictures of a recording may begin a little before that. */
const STARTS_AT_S = 10
/** No picture is decoded later than it is shown, so its first time has to lie before its second. Encoders look ahead by far less. */
const DECODED_BEFORE_S = 5
/** Behind the kind of picture and of tag: how much later than it is decoded a picture is shown. */
const [LATER_AT, LATER_BYTES, DATA_AT] = [2, 3, 5]
/** How many bytes the length of a unit takes, in the last two bits of the fifth byte of what describes the pictures. */
const LENGTH_BYTES_AT = 4

/** What describes the pictures that follow: their sets, as an MP4 holds them. */
export interface FlvHead {
  readonly kind: "Head"
  readonly described: Buffer
}

export interface FlvPicture {
  readonly kind: "Picture"
  /** When it is shown, in the recording's own time. */
  readonly atMs: number
  /** Its units, each behind its length. */
  readonly units: Buffer
}

/**
 * Reads the encoded pictures of a recording, in the order in which they are decoded, with their exact moments.
 *
 * @param fromMs Begins at a whole picture before it, wherever the file has one. All of the file, when it is left out.
 */
export class RecordingReader {
  readonly #program: RunningProgram
  readonly #tags: AsyncIterator<FlvHead | FlvPicture, undefined>

  constructor(path: string, tools: Tools, signal: AbortSignal, fromMs?: number) {
    this.#program = new RunningProgram({
      file: tools.ffmpeg, folder: tools.folder,
      args: [
        "-hide_banner", "-loglevel", "error", ...fromMs === undefined ? [] : seekTo(fromMs / MS_PER_SECOND), "-copyts", ...opened(path), "-map", "0:V:0", "-c", "copy",
        "-bsf:v", `setts=time_base=1/${MS_PER_SECOND}:ts=(PTS*TB+${STARTS_AT_S})*${STEPS_IN_A_MS}/TB,setts=dts=max(PREV_OUTDTS+1\\,PTS-${DECODED_BEFORE_S * STEPS_IN_A_MS * MS_PER_SECOND})`,
        "-f", "flv", "pipe:1",
      ],
    }, signal)
    this.#tags = tagsIn(this.#program.outputInPieces())
  }

  /** Nothing once the recording is over. */
  async next(): Promise<FlvHead | FlvPicture | undefined> {
    try {
      const { value } = await this.#tags.next()
      if (value) return value
    } catch (error) {
      // It breaks off because its program did, which says why.
      await this.#program.ended
      throw error
    }
    await this.#program.ended
    return undefined
  }

  /** Resolves once its program is gone. */
  async stop(): Promise<void> {
    await this.#program.stop()
  }
}

/** The units of a picture, without their lengths. @param lengthBytes What `lengthBytesIn` says. */
export function unitsBehindLengths(units: Buffer, lengthBytes: number): Buffer[] {
  const found: Buffer[] = []
  for (let at = 0; at < units.length;) {
    const from = at + lengthBytes
    const until = from + (from <= units.length ? units.readUIntBE(at, lengthBytes) : 0)
    if (until === from || until > units.length) throw new BrokenRecording("A picture of a recording breaks off")
    found.push(units.subarray(from, until))
    at = until
  }
  return found
}

export const lengthBytesIn = (described: Buffer): number => ((described[LENGTH_BYTES_AT] ?? 0) & 3) + 1

/** @param pieces An FLV, wherever its pieces end. */
export async function* tagsIn(pieces: AsyncIterator<Buffer>): AsyncGenerator<FlvHead | FlvPicture, undefined> {
  const bytes = new ByteReader(pieces)
  await bytes.take(FLV_BEGIN.length)
  for (;;) {
    const head = await bytes.take(TAG_HEAD)
    if (!head) return undefined
    const data = await bytes.take(head.readUIntBE(1, 3))
    if (!data || !await bytes.take(NUMBER_BYTES)) throw new BrokenRecording("A recording could not be read to its end")
    if (head[0] !== VIDEO || data.length < DATA_AT) continue
    if (data[1] === HEAD) yield { kind: "Head", described: data.subarray(DATA_AT) }
    // What is left stands at the very end and says only that nothing more comes.
    else if (data.length > DATA_AT) yield { kind: "Picture", atMs: momentIn(head, data), units: data.subarray(DATA_AT) }
  }
}

function momentIn(head: Buffer, data: Buffer): number {
  // The highest byte of a time stands behind the other three.
  const decoded = (head[7] ?? 0) * 2 ** 24 + head.readUIntBE(4, 3)
  return (decoded + data.readIntBE(LATER_AT, LATER_BYTES)) / STEPS_IN_A_MS - STARTS_AT_S * MS_PER_SECOND
}

/** Gives a stream in pieces of the lengths that are asked for. */
class ByteReader {
  readonly #pieces: AsyncIterator<Buffer>
  #held: Buffer = Buffer.alloc(0)

  constructor(pieces: AsyncIterator<Buffer>) {
    this.#pieces = pieces
  }

  /** Nothing when the stream ends before. */
  async take(length: number): Promise<Buffer | undefined> {
    if (this.#held.length < length) {
      const pieces = [this.#held]
      let size = this.#held.length
      while (size < length) {
        const { value, done } = await this.#pieces.next()
        if (done) return undefined
        pieces.push(value)
        size += value.length
      }
      this.#held = Buffer.concat(pieces)
    }
    const taken = this.#held.subarray(0, length)
    this.#held = this.#held.subarray(length)
    return taken
  }
}
