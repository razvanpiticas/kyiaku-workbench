/** Similarity of the spectra of two half seconds. */
function alike(a: Float32Array, b: Float32Array): number {
  let aa = 0, ab = 0, bb = 0
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0, y = b[i] ?? 0
    aa += x * x
    ab += x * y
    bb += y * y
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : aa === bb ? 1 : 0
}

const SIDE = 8

/** The eight seconds around a turn sound more alike on either side than across it. */
export class SongParts {
  readonly #parts: Float32Array[] = []
  #current = new Float32Array(64)
  #heard = 0

  take(row: Float32Array): void {
    for (let i = 0; i < 64; i += 1) this.#current[i] = (this.#current[i] ?? 0) + (row[i + 4] ?? 0)
    this.#heard += 1
    if (this.#heard === 50) {
      this.#parts.push(this.#current)
      this.#current = new Float32Array(64)
      this.#heard = 0
    }
  }

  boundaries(): number[] {
    const turns: number[] = []
    let best = 0
    for (let at = SIDE; at + SIDE <= this.#parts.length; at += 1) {
      const before = this.#parts.slice(at - SIDE, at)
      const after = this.#parts.slice(at, at + SIDE)
      const similar = (a: Float32Array[], b: Float32Array[]) => a.reduce((sum, x) => sum + b.reduce((total, y) => total + alike(x, y), 0), 0)
      const contrast = (similar(before, before) + similar(after, after) - 2 * similar(before, after)) / (2 * SIDE * SIDE)
      if (contrast <= 0.2) continue
      const last = turns.at(-1)
      if (last !== undefined && at - last < SIDE * 2) {
        if (contrast <= best) continue
        turns.pop()
      }
      turns.push(at)
      best = contrast
    }
    return turns.map(at => at * 500)
  }
}
