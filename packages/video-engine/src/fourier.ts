/** Compares sounds of up to `size` samples at every shift in one go. The size is a power of two. */
export class Fourier {
  readonly #size: number
  readonly #cosines: Float64Array
  readonly #sines: Float64Array

  constructor(size: number) {
    if (size < 2 || !Number.isInteger(Math.log2(size))) throw new Error(`${size} is no power of two`)
    this.#size = size
    this.#cosines = Float64Array.from({ length: size / 2 }, (_, at) => Math.cos(2 * Math.PI * at / size))
    this.#sines = Float64Array.from({ length: size / 2 }, (_, at) => Math.sin(2 * Math.PI * at / size))
  }

  /**
   * How alike two sounds are at each shift: the value at `s` is the sum of `one[n] * other[n + s]`. The sounds go round, so
   * a shift to the left stands at the end, `size` higher.
   *
   * @param byPhase Every pitch counts the same, however loud it is. The top is then narrow, also when a room or a
   * microphone changed the sound.
   */
  correlate(one: Float64Array, other: Float64Array, byPhase: boolean): Float64Array {
    const size = this.#size
    // Both sounds go through together, one as the real and one as the imaginary part, and are taken apart below.
    const real = new Float64Array(size)
    const imaginary = new Float64Array(size)
    real.set(one)
    imaginary.set(other)
    this.#transform(real, imaginary)
    const productReal = new Float64Array(size)
    const productImaginary = new Float64Array(size)
    for (let at = 0; at < size; at += 1) {
      const mirror = (size - at) % size
      const a = real[at] ?? 0, b = imaginary[at] ?? 0, c = real[mirror] ?? 0, d = imaginary[mirror] ?? 0
      const oneReal = (a + c) / 2, oneImaginary = (b - d) / 2
      const otherReal = (b + d) / 2, otherImaginary = (c - a) / 2
      const alikeReal = oneReal * otherReal + oneImaginary * otherImaginary
      const alikeImaginary = oneReal * otherImaginary - oneImaginary * otherReal
      const weight = byPhase ? Math.hypot(alikeReal, alikeImaginary) : 1
      if (weight === 0) continue
      productReal[at] = alikeReal / weight / size
      // The way back is the way there with the sign of the imaginary part turned. The result has none.
      productImaginary[at] = -alikeImaginary / weight / size
    }
    this.#transform(productReal, productImaginary)
    return productReal
  }

  #transform(real: Float64Array, imaginary: Float64Array): void {
    const size = this.#size
    for (let at = 1, mirrored = 0; at < size; at += 1) {
      let bit = size >> 1
      for (; mirrored & bit; bit >>= 1) mirrored ^= bit
      mirrored ^= bit
      if (at >= mirrored) continue
      swap(real, at, mirrored)
      swap(imaginary, at, mirrored)
    }
    for (let half = 1; half < size; half *= 2) {
      const step = size / 2 / half
      for (let start = 0; start < size; start += 2 * half) {
        for (let at = 0; at < half; at += 1) {
          const cosine = this.#cosines[at * step] ?? 0, sine = this.#sines[at * step] ?? 0
          const low = start + at, high = low + half
          const highReal = real[high] ?? 0, highImaginary = imaginary[high] ?? 0
          const turnedReal = highReal * cosine + highImaginary * sine
          const turnedImaginary = highImaginary * cosine - highReal * sine
          const lowReal = real[low] ?? 0, lowImaginary = imaginary[low] ?? 0
          real[high] = lowReal - turnedReal
          imaginary[high] = lowImaginary - turnedImaginary
          real[low] = lowReal + turnedReal
          imaginary[low] = lowImaginary + turnedImaginary
        }
      }
    }
  }
}

function swap(values: Float64Array, one: number, other: number): void {
  const kept = values[one] ?? 0
  values[one] = values[other] ?? 0
  values[other] = kept
}
