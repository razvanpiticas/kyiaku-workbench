import type { RunningProgram } from "./running-program.ts"

const HEADER_END = "ENDHDR\n"
const MAX_HEADER = 512

/** The dimensions precede each frame, after phone rotation. Keep only the frame being read. */
export async function* readPam(reader: RunningProgram, channels: 3 | 4) {
  let header = Buffer.alloc(0)
  let frame: { width: number, height: number, bytes: Uint8Array } | undefined
  let at = 0
  for await (let piece of reader.outputInPieces()) {
    while (piece.length) {
      if (!frame) {
        header = Buffer.concat([header, piece])
        const ends = header.indexOf(HEADER_END)
        if (ends < 0 && header.length <= MAX_HEADER) break
        const text = header.toString("ascii", 0, ends)
        const width = Number(/\bWIDTH (\d+)/.exec(text)?.[1])
        const height = Number(/\bHEIGHT (\d+)/.exec(text)?.[1])
        if (ends < 0 || ends > MAX_HEADER || !width || !height || !text.includes("DEPTH " + channels + "\n")) throw new Error("The picture couldn't be read.")
        piece = header.subarray(ends + HEADER_END.length)
        header = Buffer.alloc(0)
        frame = { width, height, bytes: Buffer.allocUnsafe(width * height * channels) }
        at = 0
      }
      const taken = Math.min(piece.length, frame.bytes.length - at)
      frame.bytes.set(piece.subarray(0, taken), at)
      piece = piece.subarray(taken)
      at += taken
      if (at === frame.bytes.length) {
        yield frame
        frame = undefined
      }
    }
  }
  await reader.ended
  if (frame || header.length) throw new Error("A picture ended before it was whole.")
}
