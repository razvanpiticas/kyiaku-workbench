/** A decoded frame, in its own size, and the same picture at the resolution seen by the model. */
export interface Picture {
  readonly width: number
  readonly height: number
  /** One byte each for red, green and blue, in that order. */
  readonly rgb: Uint8Array
}

export interface Canvas {
  readonly width: number
  readonly height: number
  /** Red first, then green, then blue. Each colour has a whole plane, from 0 to 1. */
  readonly planes: Float32Array
}

export interface Matte extends Canvas {
  readonly alpha: Float32Array
}

export interface LastPicture {
  readonly picture: Picture
  readonly rgba: Uint8Array
}

export interface Flow {
  readonly width: number
  readonly height: number
  /** From now to before, in pixels of the quarter-size picture. First all horizontal offsets, then vertical. */
  readonly offsets: Float32Array
}

const CHANNELS = 3
const SOLID = 0.95
const CLEAR = 0.05
const CUT = 40 / 255
const FLICKER = 0.1
const SCALE_OF_FLOW = 4

/** Bilinear sampling uses pixel centres, including at the four outer edges. */
export function shownTo(model: { width: number, height: number }, picture: Picture): Canvas {
  const { width, height } = model
  const pixels = width * height
  const planes = new Float32Array(CHANNELS * pixels)
  for (let y = 0; y < height; y++) {
    const row = Math.max(0, (y + 0.5) * picture.height / height - 0.5)
    const top = Math.floor(row)
    const down = row - top
    const next = top + 1 < picture.height ? picture.width * CHANNELS : 0
    for (let x = 0; x < width; x++) {
      const col = Math.max(0, (x + 0.5) * picture.width / width - 0.5)
      const left = Math.floor(col)
      const right = col - left
      const step = left + 1 < picture.width ? CHANNELS : 0
      for (let colour = 0; colour < CHANNELS; colour++) {
        const at = (top * picture.width + left) * CHANNELS + colour
        const a = (picture.rgb[at] ?? 0) * (1 - right) + (picture.rgb[at + step] ?? 0) * right
        const b = (picture.rgb[at + next] ?? 0) * (1 - right) + (picture.rgb[at + next + step] ?? 0) * right
        planes[colour * pixels + y * width + x] = (a * (1 - down) + b * down) / 255
      }
    }
  }
  return { width, height, planes }
}

/** At a cut the past tells us nothing. */
export function beginsAnew(now: Canvas, before: Canvas): boolean {
  if (now.width !== before.width || now.height !== before.height) return true
  let change = 0
  for (let at = 0; at < now.planes.length; at++) change += Math.abs((now.planes[at] ?? 0) - (before.planes[at] ?? 0))
  return change > CUT * now.planes.length
}

function value(plane: Float32Array, width: number, height: number, x: number, y: number, start = 0): number {
  const left = Math.max(0, Math.min(width - 1, x))
  const top = Math.max(0, Math.min(height - 1, y))
  const col = Math.floor(left)
  const row = Math.floor(top)
  const right = col + 1 < width ? 1 : 0
  const down = row + 1 < height ? width : 0
  const at = start + row * width + col
  const a = (plane[at] ?? 0) * (1 - left + col) + (plane[at + right] ?? 0) * (left - col)
  const b = (plane[at + down] ?? 0) * (1 - left + col) + (plane[at + down + right] ?? 0) * (left - col)
  return a * (1 - top + row) + b * (top - row)
}

/**
 * Move the old matte to the new picture. Trust it less where a point travelled far, or the colour that
 * used to be there is gone (something passed in front). The next picture starts from this steady one.
 */
export function steady(now: Matte, before: Matte, flow: Flow): void {
  const { width, height } = now
  const pixels = width * height
  for (let y = 0; y < height; y++) {
    const row = (y + 0.5) * flow.height / height - 0.5
    for (let x = 0; x < width; x++) {
      const at = y * width + x
      const col = (x + 0.5) * flow.width / width - 0.5
      const dx = SCALE_OF_FLOW * value(flow.offsets, flow.width, flow.height, col, row)
      const dy = SCALE_OF_FLOW * value(flow.offsets, flow.width, flow.height, col, row, flow.width * flow.height)
      const oldX = x + dx
      const oldY = y + dy
      if (oldX < 0 || oldX > width - 1 || oldY < 0 || oldY > height - 1) continue
      const last = value(before.alpha, width, height, oldX, oldY)
      const current = now.alpha[at] ?? 0
      if (Math.abs(current - last) < 1 / 255) continue
      let difference = 0
      for (let offset = 0; offset < now.planes.length; offset += pixels) {
        const channel = value(before.planes, width, height, oldX, oldY, offset)
        difference += Math.abs((now.planes[at + offset] ?? 0) - channel)
      }
      const moved = Math.sqrt(dx * dx + dy * dy)
      const trust = 0.8 / (1 + moved / 12 + difference * 3)
      now.alpha[at] = current + (last - current) * trust
    }
  }
}

/** One picture late, replace a single flash where both neighbours agree. */
export function withoutFlash(before: Float32Array, now: Float32Array, after: Float32Array): void {
  for (let i = 0; i < now.length; i++) {
    const first = before[i] ?? 0
    const last = after[i] ?? 0
    const current = now[i] ?? 0
    if (Math.abs(first - last) <= FLICKER && Math.abs(first - current) > FLICKER && Math.abs(last - current) > FLICKER) {
      now[i] = (first + last) / 2
    }
  }
}

/** Upsample with the original colours as a guide. Across an edge, give most weight to the same side. */
export function cutOut(picture: Picture, matte: Matte, last?: LastPicture): Buffer {
  const { width, height, rgb } = picture
  const output = Buffer.allocUnsafe(width * height * 4)
  for (let y = 0; y < height; y++) {
    const row = Math.max(0, (y + 0.5) * matte.height / height - 0.5)
    for (let x = 0; x < width; x++) {
      const col = Math.max(0, (x + 0.5) * matte.width / width - 0.5)
      const at = y * width + x
      const pixel = at * 4
      output[pixel] = rgb[at * CHANNELS] ?? 0
      output[pixel + 1] = rgb[at * CHANNELS + 1] ?? 0
      output[pixel + 2] = rgb[at * CHANNELS + 2] ?? 0
      output[pixel + 3] = Math.round(255 * guided(matte, col, row, output, pixel))
    }
  }
  if (last) keepStill(output, picture, last)
  removeRoomColour(output, width, height)
  return output
}

/**
 * Where even the adjacent colours stood still, a sudden jump of the mask cannot be motion. Limit it here
 * at the original size, so the upsampling itself cannot shimmer. A moving edge is free to move at once.
 */
function keepStill(output: Buffer, { rgb, width, height }: Picture, last: LastPicture): void {
  const before = last.picture.rgb
  for (let at = 0; at < width * height; at++) {
    const index = at * 4 + 3
    const alpha = last.rgba[index] ?? 0
    const change = (output[index] ?? 0) - alpha
    if (Math.abs(change) <= 3) continue
    const x = at % width
    const y = Math.floor(at / width)
    let colour = 0
    for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1) && colour < 12; row++) {
      const start = CHANNELS * (row * width + Math.max(0, x - 1))
      const end = CHANNELS * (row * width + Math.min(width, x + 2))
      for (let i = start; i < end; i++) colour = Math.max(colour, Math.abs((rgb[i] ?? 0) - (before[i] ?? 0)))
    }
    if (colour >= 12) continue
    const limit = 3 + 2 * Math.max(0, colour - 2) ** 2
    output[index] = alpha + Math.max(-limit, Math.min(limit, change))
  }
}

function guided({ width, height, alpha, planes }: Matte, col: number, row: number, output: Buffer, pixel: number): number {
  const left = Math.floor(col)
  const top = Math.floor(row)
  const right = Math.min(width - 1, left + 1)
  const bottom = Math.min(height - 1, top + 1)
  const pixels = width * height
  const a = alpha[top * width + left] ?? 0
  if (a === alpha[top * width + right] && a === alpha[bottom * width + left] && a === alpha[bottom * width + right]) return a
  let sum = 0
  let weights = 0
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      const at = y * width + x
      let distance = 0
      for (let channel = 0; channel < CHANNELS; channel++) {
        const difference = (output[pixel + channel] ?? 0) / 255 - (planes[at + channel * pixels] ?? 0)
        distance += difference * difference
      }
      const weight = (1 - Math.abs(col - x)) * (1 - Math.abs(row - y)) / (0.01 + distance)
      sum += (alpha[at] ?? 0) * weight
      weights += weight
    }
  }
  return sum / weights
}

/** Spread the nearest solid colour outwards through soft edges, leaving the alpha itself untouched. */
function removeRoomColour(rgba: Buffer, width: number, height: number): void {
  const furthest = 12
  const solid = Math.round(SOLID * 255)
  const clear = Math.round(CLEAR * 255)
  for (let pixel = 0; pixel < width * height; pixel++) {
    const at = pixel * 4
    const alpha = rgba[at + 3] ?? 0
    if (alpha >= solid || alpha <= clear) continue
    const x = pixel % width
    const y = Math.floor(pixel / width)
    for (let distance = 1; distance <= furthest; distance++) {
      let red = 0
      let green = 0
      let blue = 0
      let count = 0
      for (let dy = -distance; dy <= distance; dy += distance) {
        if (y + dy < 0 || y + dy >= height) continue
        for (let dx = -distance; dx <= distance; dx += distance) {
          if (x + dx < 0 || x + dx >= width) continue
          const neighbour = (pixel + dx + dy * width) * 4
          if ((rgba[neighbour + 3] ?? 0) < solid) continue
          red += rgba[neighbour] ?? 0
          green += rgba[neighbour + 1] ?? 0
          blue += rgba[neighbour + 2] ?? 0
          count++
        }
      }
      if (!count) continue
      const keep = (alpha / 255) ** 2
      rgba[at] = Math.round((rgba[at] ?? 0) * keep + red / count * (1 - keep))
      rgba[at + 1] = Math.round((rgba[at + 1] ?? 0) * keep + green / count * (1 - keep))
      rgba[at + 2] = Math.round((rgba[at + 2] ?? 0) * keep + blue / count * (1 - keep))
      break
    }
  }
}
