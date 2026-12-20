/** Room between a title and its line. */
const GAP = 12
/** The least of the line that stays in the console. */
const STUB = 6
/** Ends that nearly meet get a straight line. */
const STRAIGHT = 4

interface Ends {
  /** Where the title ends, and the middle of its last line. */
  readonly title: { readonly x: number, readonly y: number }
  /** The left edge of the website. */
  readonly edge: number
  /** The height where the website's part goes on. */
  readonly middle: number
  /** How many of the screen's pixels one pixel of the window takes. */
  readonly scale: number
}

/** A line that covers the screen's pixels only in part is drawn paler, so it is a whole number of them wide. */
function lineWidth(scale: number): number {
  return Math.max(1, Math.round(scale)) / scale
}

/** The middle of the line nearest to a position that fills whole pixels of the screen. */
function onPixels(position: number, scale: number): number {
  const half = lineWidth(scale) / 2
  return Math.round((position - half) * scale) / scale + half
}

/** The console's part of the line: from the title to the divider, and along it when the record is higher or lower. */
export function consoleLine({ title, edge, middle: end, scale }: Ends): string {
  const x = Math.round(Math.min(title.x + GAP, edge - STUB))
  const middle = onPixels(end, scale)
  const y = Math.abs(title.y - middle) < STRAIGHT ? middle : onPixels(title.y, scale)
  const divider = onPixels(edge - lineWidth(scale) / 2, scale)
  return y === middle ? `M${x} ${y}H${edge}` : `M${x} ${y}H${divider}V${middle}H${edge}`
}

/** The last line of a text, which can take several. Nothing comes back when the list cuts it off. */
export function endInView(text: HTMLElement, list: HTMLElement): DOMRect | undefined {
  const end = [...text.getClientRects()].at(-1)
  const clip = list.getBoundingClientRect()
  return end && end.top >= clip.top - 1 && end.bottom <= clip.bottom + 1 ? end : undefined
}

interface ConnectorParts {
  readonly line: SVGPathElement
  readonly title: HTMLElement
  /** The line leaves at its right edge, at the height of the title's last line. */
  readonly start: HTMLElement
  /** Cuts off the titles that were scrolled away. */
  readonly list: HTMLElement
  readonly pane: HTMLElement
  /** Height of the record's middle from the top of the website. */
  readonly middle: () => number
  /** Hears whether the title is on screen, whenever that changes. */
  readonly onVisible: (visible: boolean) => void
}

/** Draws the console's part of the line and keeps it between its two ends, until `stop`. */
export function drawConnector({ line, title, start, list, pane, middle, onVisible }: ConnectorParts): { update: () => void, stop: () => void } {
  let frame = 0
  let visible = false
  const tell = (next: boolean) => {
    if (next === visible) return
    visible = next
    onVisible(next)
  }
  const draw = () => {
    const path = pathNow()
    if (path === undefined) line.removeAttribute("d")
    else {
      line.style.strokeWidth = `${lineWidth(devicePixelRatio)}px`
      line.setAttribute("d", path)
    }
    tell(path !== undefined)
  }
  const pathNow = () => {
    const end = endInView(title, list)
    if (!end) return undefined
    const y = (end.top + end.bottom) / 2
    // An open menu covers the title.
    if (!title.contains(document.elementFromPoint(end.right - 1, y))) return undefined
    const { left, top, bottom } = pane.getBoundingClientRect()
    // The host places the website on whole pixels.
    const height = Math.round(top) + middle()
    const x = Math.max(end.right, start.getBoundingClientRect().right)
    return height > bottom ? undefined : consoleLine({ title: { x, y }, edge: Math.round(left), middle: height, scale: devicePixelRatio })
  }
  /** Any number of changes costs one look per frame. */
  const update = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(draw)
  }
  const sizes = new ResizeObserver(update)
  for (const element of [title, list, pane]) sizes.observe(element)
  // What comes, goes or grows beside the list moves it without changing its own size.
  const console = list.parentElement
  const watch = () => { for (const part of console?.children ?? []) sizes.observe(part) }
  const parts = new MutationObserver(() => {
    watch()
    update()
  })
  if (console) parts.observe(console, { childList: true })
  watch()
  const menus = new MutationObserver(update)
  for (const bar of document.querySelectorAll(".tools")) menus.observe(bar, { childList: true, subtree: true })
  window.addEventListener("resize", update)
  document.addEventListener("scroll", update, true)
  update()
  return {
    update,
    stop: () => {
      cancelAnimationFrame(frame)
      sizes.disconnect()
      parts.disconnect()
      menus.disconnect()
      window.removeEventListener("resize", update)
      document.removeEventListener("scroll", update, true)
      line.removeAttribute("d")
      tell(false)
    },
  }
}
