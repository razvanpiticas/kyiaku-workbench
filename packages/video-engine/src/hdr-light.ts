/** PQ, in absolute nits (SMPTE ST 2084). A table keeps exponentiation out of the loop over points. */
const STEPS = 4096
const NITS = Float64Array.from({ length: STEPS + 1 }, (_, step) => {
  const v = (step / STEPS) ** (32 / 2523)
  return 10_000 * (Math.max(0, v - 3424 / 4096) / (2413 / 128 - 2392 / 128 * v)) ** (16_384 / 2610)
})

/** The brightest point and the brightest mean of a whole picture, over all that this stretch shows. */
export class HdrLight {
  #brightest = 0
  #mean = 0

  see(piece: Uint8Array, width: number, height: number): void {
    // I420P10 stores limited BT.2020 luma and two quarter-size planes of centred chroma, all little endian.
    const values = new Uint16Array(piece.buffer, piece.byteOffset, piece.length / 2)
    const points = width * height
    let sum = 0
    for (let y = 0; y < height; y++) {
      const row = (y >> 1) * width / 2
      for (let x = 0; x < width; x++) {
        const at = points + row + (x >> 1)
        const luma = ((values[y * width + x] ?? 64) - 64) / 876
        const u = ((values[at] ?? 512) - 512) / 896
        const v = ((values[at + points / 4] ?? 512) - 512) / 896
        const brightest = luma + Math.max(1.4746 * v, -0.16455 * u - 0.57135 * v, 1.8814 * u)
        const nits = NITS[Math.round(Math.min(1, Math.max(0, brightest)) * STEPS)] ?? 0
        sum += nits
        this.#brightest = Math.max(this.#brightest, nits)
      }
    }
    this.#mean = Math.max(this.#mean, sum / points)
  }

  get values(): { maxCll: number, maxFall: number } {
    return { maxCll: Math.round(this.#brightest), maxFall: Math.round(this.#mean) }
  }
}
