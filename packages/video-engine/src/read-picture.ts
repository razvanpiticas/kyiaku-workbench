import { readFile } from "node:fs/promises"

import { fingerprintOf } from "./fingerprint.ts"
import type { PictureFacts } from "./jobs.ts"
import { ProgramFailed, runProgram } from "./run-program.ts"
import type { Tools } from "./tools.ts"
import { UnusableFile } from "./unusable-file.ts"

/** The kinds of picture that the page can draw. */
const READERS = "png_pipe,jpeg_pipe,webp_pipe"
/** Without these a picture that stops in the middle passes, with a grey lower half. */
const STRICT = ["-xerror", "-err_detect", "explode"]

/** How every PNG begins, and the chunk that ends it. Each chunk has its length before its name, and a sum behind what it holds. */
const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_END = "IEND"
const LENGTH_BYTES = 4
const AROUND_CHUNK_BYTES = 12

/** Makes sure that a picture can be drawn whole, without changing it. Throws `UnusableFile` for one that can't. How large it is seen is for the page to say, which draws it. */
export async function readPicture(path: string, tools: Tools, signal: AbortSignal): Promise<PictureFacts> {
  const [bytes, fingerprint] = await Promise.all([readFile(path), fingerprintOf(path)])
  try {
    // Given as bytes, for ffmpeg takes some letters of a picture's name for a whole row of pictures.
    await runProgram({
      file: tools.ffmpeg, folder: tools.folder, input: [withoutTail(bytes)],
      args: ["-v", "error", ...STRICT, "-protocol_whitelist", "pipe", "-format_whitelist", READERS, "-i", "pipe:0", "-map", "0:v:0", "-frames:v", "1", "-f", "null", "-"],
    }, signal)
  } catch (error) {
    if (error instanceof ProgramFailed) throw new UnusableFile("CantBeRead", error.message)
    throw error
  }
  return { fingerprint, sizeBytes: bytes.length }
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
