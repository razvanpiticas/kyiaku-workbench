import { comparisonFrames, type Pixels } from "./comparison-frames.ts"
import { writeStrip } from "./comparison-strip.ts"
import type { JobInput, JobValue } from "./jobs.ts"
import type { Tools } from "./tools.ts"

type Difference = JobValue<"compare">[number]

const TILE = 32
const CHANGED = 8
const CHANNELS = 4
const C1 = (0.01 * 255) ** 2
const C2 = (0.03 * 255) ** 2

/** Adjacent changed squares belong to one place. A partial square at an edge ends where the picture does. */
function placesOf(changed: Set<number>, columns: number, width: number, height: number): Difference["places"] {
  const places: Difference["places"] = []
  for (const start of changed) {
    const next = [start]
    changed.delete(start)
    let left = width, top = height, right = 0, bottom = 0
    for (const tile of next) {
      const col = tile % columns
      const x = col * TILE
      const y = Math.floor(tile / columns) * TILE
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + TILE)
      bottom = Math.max(bottom, y + TILE)
      const neighbours = [tile - columns, tile + columns]
      if (col > 0) neighbours.push(tile - 1)
      if (col + 1 < columns) neighbours.push(tile + 1)
      for (const neighbour of neighbours) if (changed.delete(neighbour)) next.push(neighbour)
    }
    places.push({ x: left / width, y: top / height, width: (Math.min(width, right) - left) / width, height: (Math.min(height, bottom) - top) / height })
  }
  return places
}

/** Mean absolute colour difference, largest channel difference and structural similarity on brightness in each tile. */
export function difference(one: Pixels, other: Pixels): { summary: Difference, strip: Uint8Array } {
  const { width, height } = one
  const stride = 1 + width * 3 * CHANNELS
  const strip = new Uint8Array(stride * height)
  const delta = 2 * width * CHANNELS
  const next = width * CHANNELS
  const left = one.rgba, right = other.rgba
  const columns = Math.ceil(width / TILE)
  const changed = new Set<number>()
  let total = 0, largest = 0, similarity = 0
  for (let row = 0; row * TILE < height; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      let x = 0, y = 0, xx = 0, yy = 0, xy = 0, count = 0, tileDifference = 0
      for (let v = row * TILE; v < Math.min(height, (row + 1) * TILE); v += 1) {
        for (let u = col * TILE; u < Math.min(width, (col + 1) * TILE); u += 1) {
          const index = (v * width + u) * CHANNELS
          const at = v * stride + 1 + u * CHANNELS
          const r = left[index] ?? 0, g = left[index + 1] ?? 0, b = left[index + 2] ?? 0, a = left[index + 3] ?? 0
          const rr = right[index] ?? 0, gg = right[index + 1] ?? 0, bb = right[index + 2] ?? 0, aa = right[index + 3] ?? 0
          const alpha = Math.abs(a - aa)
          const red = Math.max(alpha, Math.abs(r - rr)), green = Math.max(alpha, Math.abs(g - gg)), blue = Math.max(alpha, Math.abs(b - bb))
          largest = Math.max(largest, red, green, blue)
          const first = 0.2126 * r + 0.7152 * g + 0.0722 * b
          const second = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb
          strip[at] = r
          strip[at + 1] = g
          strip[at + 2] = b
          strip[at + 3] = a
          strip[at + next] = rr
          strip[at + next + 1] = gg
          strip[at + next + 2] = bb
          strip[at + next + 3] = aa
          strip[at + delta] = Math.min(255, 4 * red)
          strip[at + delta + 1] = Math.min(255, 4 * green)
          strip[at + delta + 2] = Math.min(255, 4 * blue)
          strip[at + delta + 3] = 255
          x += first
          y += second
          xx += first * first
          yy += second * second
          xy += first * second
          count += 1
          tileDifference += (red + green + blue) / 3
        }
      }
      if (tileDifference > CHANGED * count) changed.add(row * columns + col)
      total += tileDifference
      const a = x / count
      const b = y / count
      const luminance = (2 * a * b + C1) / (a * a + b * b + C1)
      const structure = (2 * (xy / count - a * b) + C2) / ((xx + yy) / count - a * a - b * b + C2)
      similarity += count * luminance * structure
    }
  }
  const pixels = width * height
  const summary = { mean: total / pixels / 255, largest: largest / 255, ssim: similarity / pixels, places: placesOf(changed, columns, width, height) }
  return { summary, strip }
}

/** Both readers and their temporary files belong to this request. A stop or a bad frame closes both. */
export async function comparePictures(jobs: JobInput<"compare">, tools: Tools, signal: AbortSignal): Promise<Difference[]> {
  const left = comparisonFrames(jobs.map(job => job.one), undefined, tools, signal)
  let right: AsyncGenerator<Pixels> | undefined
  const results: Difference[] = []
  try {
    for await (const first of left) {
      signal.throwIfAborted()
      right ??= comparisonFrames(jobs.map(job => job.other), first, tools, signal)
      const read = await right.next()
      const job = jobs[results.length]
      if (read.done || !job) throw new Error("Missing pictures.")
      const { strip, summary } = difference(first, read.value)
      await writeStrip(job.file, first.width * 3, first.height, strip, signal)
      results.push(summary)
    }
    if (results.length !== jobs.length || !(await right?.next())?.done) throw new Error("Unexpected number of pictures.")
    return results
  } finally {
    await right?.return(undefined)
  }
}
