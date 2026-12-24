import { createHash } from "node:crypto"
import { open } from "node:fs/promises"

const BLOCKS = 16
const BLOCK_BYTES = 64 * 1024
const SIZE_BYTES = 8

/**
 * SHA-256 of a file's size and of blocks spread evenly over it, the first and the last included. The same file has the
 * same one on every computer and under every name, and two hours of it take as long as a minute.
 */
export async function fingerprintOf(path: string): Promise<string> {
  const file = await open(path, "r")
  try {
    const { size } = await file.stat()
    const hash = createHash("sha256")
    const length = Buffer.alloc(SIZE_BYTES)
    length.writeBigUInt64BE(BigInt(size))
    hash.update(length)
    const block = Buffer.alloc(BLOCK_BYTES)
    const last = Math.max(0, size - BLOCK_BYTES)
    for (let index = 0; index < BLOCKS; index += 1) {
      const { bytesRead } = await file.read(block, 0, BLOCK_BYTES, Math.floor(last * index / (BLOCKS - 1)))
      hash.update(block.subarray(0, bytesRead))
    }
    return hash.digest("hex")
  } finally {
    await file.close()
  }
}
