const HEADER_BYTES = 44
const SAMPLE_BYTES = 2

/** One channel of sound as the pieces of a WAV file. */
export function wavOf(samples: Int16Array, rate: number): Uint8Array[] {
  return [pcmHeader(samples.byteLength, rate, 1, SAMPLE_BYTES), new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)]
}

/** Uncompressed, interleaved integer sound of a known length. */
export function pcmHeader(bytes: number, rate: number, channels: number, sampleBytes: number): Buffer {
  const header = Buffer.alloc(HEADER_BYTES)
  header.write("RIFF", 0, "latin1")
  header.writeUInt32LE(HEADER_BYTES - 8 + bytes, 4)
  header.write("WAVEfmt ", 8, "latin1")
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * channels * sampleBytes, 28)
  header.writeUInt16LE(channels * sampleBytes, 32)
  header.writeUInt16LE(sampleBytes * 8, 34)
  header.write("data", 36, "latin1")
  header.writeUInt32LE(bytes, 40)
  return header
}
