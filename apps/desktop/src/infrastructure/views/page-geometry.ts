/** A box in the window's pixels. */
export interface Part { left: number, top: number, right: number, bottom: number }

/** Where things lie for the member, and how to draw over them on whole pixels of the screen. */
export interface PageGeometry {
  lineWidth(): number
  pixelAt(position: number): number
  /** The middle of a line whose first pixel is this one. */
  middleFrom(pixel: number): number
  /** The part of a box that neither the window nor a scrolling area around the element cuts off. Scrollbars cover it too. */
  visiblePart(element: Element, box?: DOMRect): Part
  /** Whether the element itself can be seen at a point. Menus, notices and fixed bars of the site may lie over it. */
  isSeen(element: Element, part: Part, x: number, y: number): boolean
  /** The stretches between two points of an edge where `isSeenAt` holds. */
  seenBetween(from: number, to: number, isSeenAt: (at: number) => boolean): (readonly [number, number])[]
}

/** Runs inside the page and is sent there as text, so it can use nothing from outside. */
export function createPageGeometry(): PageGeometry {
  const CLIPPING = /auto|scroll|hidden|clip/
  /** Distance between two looks for something over the element. Where it begins is then found to the pixel. */
  const STEP = 16

  /** A line that covers the screen's pixels only in part is drawn paler, so every line here fills whole ones. */
  const lineWidth = () => Math.max(1, Math.round(devicePixelRatio))
  const pixelAt = (position: number) => Math.floor(position * devicePixelRatio)
  const middleFrom = (pixel: number) => (pixel + lineWidth() / 2) / devicePixelRatio

  const visiblePart = (element: Element, box = element.getBoundingClientRect()) => {
    const { clientWidth, clientHeight } = document.documentElement
    const part: Part = { left: Math.max(box.left, 0), top: Math.max(box.top, 0), right: Math.min(box.right, clientWidth), bottom: Math.min(box.bottom, clientHeight) }
    for (let area = element.parentElement; area && area !== document.body && area !== document.documentElement; area = area.parentElement) {
      const style = getComputedStyle(area)
      const edge = area.getBoundingClientRect()
      const [left, top] = [edge.left + area.clientLeft, edge.top + area.clientTop]
      const [right, bottom] = [left + area.clientWidth, top + area.clientHeight]
      if (CLIPPING.test(style.overflowX)) {
        part.left = Math.max(part.left, left)
        part.right = Math.min(part.right, right)
      }
      if (CLIPPING.test(style.overflowY)) {
        part.top = Math.max(part.top, top)
        part.bottom = Math.min(part.bottom, bottom)
      }
      if (style.position === "fixed") break
    }
    return part
  }

  const isSeen = (element: Element, { left, top, right, bottom }: Part, x: number, y: number) => {
    const hit = document.elementFromPoint(Math.max(left + 1, Math.min(x, right - 1)), Math.max(top + 1, Math.min(y, bottom - 1)))
    return !hit || element.contains(hit) || hit.contains(element)
  }

  const seenBetween = (from: number, to: number, isSeenAt: (at: number) => boolean) => {
    const stretches: (readonly [number, number])[] = []
    let start = isSeenAt(from) ? from : undefined
    for (let before = from; before < to; before += STEP) {
      const after = Math.min(before + STEP, to)
      const seen = start !== undefined
      if (isSeenAt(after) === seen) continue
      let [same, other] = [before, after]
      while (other - same > 1) {
        const half = same + Math.floor((other - same) / 2)
        if (isSeenAt(half) === seen) same = half
        else other = half
      }
      if (start === undefined) start = other
      else {
        stretches.push([start, same])
        start = undefined
      }
    }
    if (start !== undefined) stretches.push([start, to])
    return stretches
  }

  return { lineWidth, pixelAt, middleFrom, visiblePart, isSeen, seenBetween }
}
