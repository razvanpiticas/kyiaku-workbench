import { writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import { crc32, deflate } from "node:zlib"

const compress = promisify(deflate)
const PNG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)

function chunk(name: string, value: Uint8Array): Buffer {
  const block = Buffer.allocUnsafe(12 + value.byteLength)
  block.writeUInt32BE(value.byteLength)
  block.write(name, 4, "ascii")
  block.set(value, 8)
  block.writeUInt32BE(crc32(block.subarray(4, -4)), block.length - 4)
  return block
}

const end = chunk("IEND", new Uint8Array())

/** Each row already starts with filter 0. Write a standard RGBA PNG directly, without starting an encoder for every pair. */
export async function writeStrip(file: string, width: number, height: number, rows: Uint8Array, signal: AbortSignal): Promise<void> {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const pixels = await compress(rows, { level: 1 })
  await writeFile(file, Buffer.concat([PNG, chunk("IHDR", header), chunk("IDAT", pixels), end]), { flag: "wx", signal })
}
