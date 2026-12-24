const HEADER_BYTES = 44
const SAMPLE_BYTES = 2

/** One channel of sound as the pieces of a WAV file. */
export function wavOf(samples: Int16Array, rate: number): Uint8Array[] {
  const header = Buffer.alloc(HEADER_BYTES)
  header.write("RIFF", 0, "latin1")
  header.writeUInt32LE(HEADER_BYTES - 8 + samples.byteLength, 4)
  header.write("WAVEfmt ", 8, "latin1")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * SAMPLE_BYTES, 28)
  header.writeUInt16LE(SAMPLE_BYTES, 32)
  header.writeUInt16LE(SAMPLE_BYTES * 8, 34)
  header.write("data", 36, "latin1")
  header.writeUInt32LE(samples.byteLength, 40)
  return [header, new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)]
}
