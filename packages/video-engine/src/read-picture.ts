import { readFile } from "node:fs/promises"

import { fingerprintOf } from "./fingerprint.ts"
import type { PictureFacts } from "./jobs.ts"
import { ProgramFailed, runProgram } from "./run-program.ts"
import type { Tools } from "./tools.ts"
import { UnusableFile } from "./unusable-file.ts"

/** The kinds of picture that the page can draw. */
const READERS = "png_pipe,jpeg_pipe,webp_pipe,gif,gif_pipe,apng,svg_pipe"
/** Without these a picture that stops in the middle passes, with a grey lower half. */
const STRICT = ["-xerror", "-err_detect", "explode"]

/** How every PNG begins, and the chunk that ends it. Each chunk has its length before its name, and a sum behind what it holds. */
const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_END = "IEND"
const LENGTH_BYTES = 4
const AROUND_CHUNK_BYTES = 12

/** Read the decoded dimensions after orientation. A frame checksum makes the decoder finish the picture without shipping its pixels. */
export async function readPicture(path: string, tools: Tools, signal: AbortSignal): Promise<PictureFacts> {
  const [bytes, fingerprint] = await Promise.all([readFile(path), fingerprintOf(path)])
  try {
    const avif = /^ftypavi[fs]$/.test(bytes.toString("latin1", 4, 12))
    const vector = /\.svg$/i.test(path)
    const webp = animation(bytes)
    const source = webp?.first ?? withoutTail(bytes)
    const frame = vector ? ["-f", "svg_pipe", "-frame_size", String(source.byteLength)] : []
    // Given as bytes, for ffmpeg takes some letters of a picture's name for a whole row of pictures.
    const { output } = await runProgram({
      file: tools.ffmpeg, folder: tools.folder, input: [source],
      args: ["-v", "error", ...STRICT, "-protocol_whitelist", "pipe", "-format_whitelist", avif ? "mov" : READERS, ...frame, "-i", "pipe:0",
        "-map", "0:v:0", "-frames:v", "1", "-c:v", "rawvideo", "-f", "framehash", "-hash", "CRC32", "pipe:1"],
    }, signal)
    const match = /#dimensions 0: (\d+)x(\d+)/.exec(output.toString("ascii"))
    if (!match) throw new UnusableFile("CantBeRead", "Missing picture dimensions.")
    const width = webp?.width ?? Number(match[1]), height = webp?.height ?? Number(match[2])
    return { fingerprint, sizeBytes: bytes.length, width, height, isSeeThrough: vector || hasAlpha(bytes) }
  } catch (error) {
    if (error instanceof ProgramFailed) throw new UnusableFile("CantBeRead", error.message)
    throw error
  }
}

/** An animated WebP has a canvas of its own. The bundled decoder reads a still, so give it the first frame's image chunks. */
function animation(bytes: Buffer): { first: Buffer, width: number, height: number } | undefined {
  if (bytes.length < 30 || bytes.toString("latin1", 8, 16) !== "WEBPVP8X" || !((bytes[20] ?? 0) & 2)) return
  const width = bytes.readUIntLE(24, 3) + 1
  const height = bytes.readUIntLE(27, 3) + 1
  const length = bytes.readUInt32LE(4) + 8
  if (length > bytes.length) throw new UnusableFile("CantBeRead", "The WebP ended before the last picture.")
  let first: Buffer | undefined
  for (let at = 30; at + 8 <= length;) {
    const size = bytes.readUInt32LE(at + 4)
    const end = at + 8 + size
    if (end > length) throw new UnusableFile("CantBeRead", "The picture ended early.")
    if (!first && size > 16 && bytes.toString("latin1", at, at + 4) === "ANMF") {
      const pixels = bytes.subarray(at + 24, end)
      const header = Buffer.from(bytes.subarray(0, 30))
      header.writeUInt32LE(22 + pixels.length, 4)
      header[20] = (bytes[20] ?? 0) & 0x10
      bytes.copy(header, 24, at + 14, at + 20)
      first = Buffer.concat([header, pixels])
    }
    at = end + size % 2
  }
  if (!first) throw new UnusableFile("CantBeRead", "The WebP has no pictures.")
  return { first, width, height }
}

/** Whether the format of this image carries transparency, even where an opaque first pixel would hide it. */
function hasAlpha(bytes: Buffer): boolean {
  if (bytes.subarray(0, PNG_START.length).equals(PNG_START)) {
    // IHDR has a colour type of 4 for grey with alpha and 6 for colour with alpha. Palettes can have a tRNS chunk.
    const colour = bytes[25]
    return colour === 4 || colour === 6 || bytes.includes("tRNS")
  }
  if (bytes.toString("ascii", 8, 12) !== "WEBP") return false
  const type = bytes.toString("ascii", 12, 16)
  return (type === "VP8X" && ((bytes[20] ?? 0) & 0x10) !== 0) || (type === "VP8L" && ((bytes[24] ?? 0) & 0x10) !== 0)
}

/** A PNG up to its own end. Some programs write more behind that: every viewer passes over it, and ffmpeg would refuse the picture. One without an end stays as it is. */
function withoutTail(bytes: Buffer): Buffer {
  if (!bytes.subarray(0, PNG_START.length).equals(PNG_START)) return bytes
  for (let at = PNG_START.length; at + AROUND_CHUNK_BYTES <= bytes.length;) {
    const next = at + AROUND_CHUNK_BYTES + bytes.readUInt32BE(at)
    if (bytes.toString("latin1", at + LENGTH_BYTES, at + LENGTH_BYTES + PNG_END.length) === PNG_END) return bytes.subarray(0, next)
    at = next
  }
  return bytes
}
