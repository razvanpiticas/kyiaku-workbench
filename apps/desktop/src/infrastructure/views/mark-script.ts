/** What the page shows of a record: how many drawn elements carry its id, and where the middle of the only one is. */
export interface MarkReport {
  readonly matches: number
  readonly middle?: number
}

export interface MarkScript {
  /** Outlines the record from now on, and reports every change. `scroll` brings it into view the first time. */
  follow(entity: string, scroll: boolean, joined: boolean, color: string): void
  /** Draws or removes the line from the edge of the page to the record. */
  join(joined: boolean): void
  stop(): void
}

/**
 * Runs in a world of its own inside the page and is sent there as text, so it can use nothing from outside. It finds a
 * record by its `data-entity` alone. Its drawing lies above the page, takes no clicks and changes no element of the site.
 */
export function installMarkScript(): void {
  const SVG = "http://www.w3.org/2000/svg"
  const CLIPPING = /auto|scroll|hidden|clip/
  /** Distance between two looks for something over the record. Where it begins is then found to the pixel. */
  const STEP = 16
  const report = (globalThis as unknown as { workbenchReport: (message: string) => void }).workbenchReport

  // A document keeps one drawing, whoever asks for it.
  const before = (globalThis as unknown as { workbenchMark?: MarkScript }).workbenchMark
  before?.stop()

  let followed: { entity: string, scroll: boolean } | undefined
  let joined = false
  let last = ""
  let scheduled: (() => void) | undefined
  let watched: Element | undefined

  const layer = document.createElement("div")
  const drawing = document.createElementNS(SVG, "svg")
  const outline = document.createElementNS(SVG, "path")
  const line = document.createElementNS(SVG, "path")
  layer.popover = "manual"
  layer.ariaHidden = "true"
  // Nothing of the site's own style may reach it.
  for (const [name, value] of Object.entries({
    all: "initial", position: "fixed", inset: "0", width: "100%", height: "100%", margin: "0", border: "0", padding: "0",
    background: "none", overflow: "hidden", "pointer-events": "none",
  })) layer.style.setProperty(name, value, "important")
  for (const [name, value] of [["width", "100%"], ["height", "100%"], ["fill", "none"]] as const) drawing.setAttribute(name, value)
  drawing.append(outline, line)
  layer.attachShadow({ mode: "closed" }).append(drawing)

  /** A line that covers the screen's pixels only in part is drawn paler, so every line here fills whole ones. */
  const lineWidth = () => Math.max(1, Math.round(devicePixelRatio))
  const pixelAt = (position: number) => Math.floor(position * devicePixelRatio)
  /** The middle of a line whose first pixel is this one. */
  const middleFrom = (pixel: number) => (pixel + lineWidth() / 2) / devicePixelRatio

  const erase = () => layer.remove()

  /** Every drawn element that carries the id. What lies behind an open dialog is hidden from the member's reader too. */
  const find = (entity: string) => [...document.querySelectorAll(`[data-entity="${CSS.escape(entity)}"]`)].filter(element => {
    const { width, height } = element.getBoundingClientRect()
    return width > 0 && height > 0 && !element.closest("[aria-hidden=true]")
      && element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
  })

  interface Part { left: number, top: number, right: number, bottom: number }
  /** The part that neither the window nor a scrolling area of the page cuts off. Scrollbars cover it too. */
  const visiblePart = (element: Element) => {
    const box = element.getBoundingClientRect()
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
    return { box, part }
  }

  /** Whether the record itself can be seen at a point. Menus, notices and fixed bars of the site may lie over it. */
  const isSeen = (element: Element, { left, top, right, bottom }: Part, x: number, y: number) => {
    const hit = document.elementFromPoint(Math.max(left + 1, Math.min(x, right - 1)), Math.max(top + 1, Math.min(y, bottom - 1)))
    return !hit || element.contains(hit) || hit.contains(element)
  }

  /** The stretches between two points of an edge where the record can be seen. */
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

  /** Edges that are cut off stay open, so nothing is drawn beside a scrolling area or over the rest of the site. */
  const outlineOf = (element: Element, { box, part }: ReturnType<typeof visiblePart>) => {
    const inner = (near: number, far: number) => [middleFrom(pixelAt(near)), middleFrom(Math.max(pixelAt(far) - lineWidth(), pixelAt(near)))] as const
    const [[left, right], [top, bottom]] = [inner(part.left, part.right), inner(part.top, part.bottom)]
    const across = (y: number) => seenBetween(left, right, x => isSeen(element, part, x, y)).map(([from, to]) => `M${from} ${y}H${to}`)
    const down = (x: number) => seenBetween(top, bottom, y => isSeen(element, part, x, y)).map(([from, to]) => `M${x} ${from}V${to}`)
    return [
      ...part.top <= box.top + 1 ? across(top) : [],
      ...part.bottom >= box.bottom - 1 ? across(bottom) : [],
      ...part.left <= box.left + 1 ? down(left) : [],
      ...part.right >= box.right - 1 ? down(right) : [],
    ].join("")
  }

  const bringIntoView = (element: Element) => {
    const { box, part } = visiblePart(element)
    const tall = box.height > innerHeight
    if (part.top > box.top + 1 || (part.bottom < box.bottom - 1 && !tall) || part.right <= part.left) {
      element.scrollIntoView({ block: tall ? "start" : "center", inline: "nearest", behavior: "instant" })
    }
  }

  /** Where the line ends: in the middle of the record's near edge, or of the longest stretch of it that nothing covers. */
  const middleOf = (element: Element, part: Part) => {
    const { left, top, right, bottom } = part
    if (right - left < 2 || bottom - top < 2) return undefined
    const between = (from: number, to: number) => middleFrom(pixelAt((from + to) / 2))
    const isSeenAt = (y: number) => isSeen(element, part, left, y)
    const middle = between(top, bottom)
    if (isSeenAt(middle)) return middle
    const [longest] = seenBetween(top, bottom, isSeenAt).sort(([from, to], [start, end]) => end - start - (to - from))
    return longest && longest[1] - longest[0] >= 2 ? between(...longest) : undefined
  }

  const update = () => {
    if (!followed) return
    const matches = find(followed.entity)
    const only = matches.length === 1 ? matches[0] : undefined
    if (only !== watched) {
      if (watched) sizes.unobserve(watched)
      if (only) sizes.observe(only)
      watched = only
    }
    if (only && followed.scroll) {
      followed.scroll = false
      bringIntoView(only)
    }
    const place = only && visiblePart(only)
    const middle = only && place && middleOf(only, place.part)
    if (only && place && middle !== undefined) {
      if (!layer.isConnected) {
        document.documentElement.append(layer)
        layer.showPopover()
      }
      drawing.setAttribute("stroke-width", String(lineWidth() / devicePixelRatio))
      outline.setAttribute("d", outlineOf(only, place))
      line.setAttribute("d", joined ? `M0 ${middle}H${(pixelAt(place.part.left) + lineWidth()) / devicePixelRatio}` : "")
    } else {
      erase()
    }
    const message = JSON.stringify({ matches: matches.length, ...(middle !== undefined && { middle }) })
    if (message === last) return
    last = message
    report(message)
  }

  /** Any number of changes costs one look per frame. A hidden page draws no frames. */
  const schedule = () => {
    if (scheduled || !followed) return
    const run = () => {
      scheduled = undefined
      update()
    }
    if (document.visibilityState === "visible") {
      const frame = requestAnimationFrame(run)
      scheduled = () => cancelAnimationFrame(frame)
    } else {
      const timer = setTimeout(run, 100)
      scheduled = () => clearTimeout(timer)
    }
  }
  /** The host forgot what it heard while nobody could see the page, and after a zoom it counts in other pixels. */
  const reportAgain = () => {
    scheduled?.()
    scheduled = undefined
    last = ""
    schedule()
  }
  const changes = new MutationObserver(schedule)
  const sizes = new ResizeObserver(schedule)
  const MOVES = ["scroll", "load", "transitionend", "animationend", "toggle"]

  const stop = () => {
    if (!followed) return
    followed = undefined
    scheduled?.()
    scheduled = undefined
    changes.disconnect()
    sizes.disconnect()
    watched = undefined
    for (const name of MOVES) document.removeEventListener(name, schedule, true)
    document.removeEventListener("visibilitychange", reportAgain)
    removeEventListener("resize", reportAgain)
    erase()
  }

  const mark: MarkScript = {
    follow: (entity, scroll, isJoined, color) => {
      stop()
      followed = { entity, scroll }
      joined = isJoined
      last = ""
      drawing.setAttribute("stroke", color)
      changes.observe(document, { childList: true, subtree: true, attributes: true, characterData: true })
      sizes.observe(document.documentElement)
      if (document.body) sizes.observe(document.body)
      for (const name of MOVES) document.addEventListener(name, schedule, true)
      document.addEventListener("visibilitychange", reportAgain)
      addEventListener("resize", reportAgain)
      schedule()
    },
    join: isJoined => {
      joined = isJoined
      schedule()
    },
    stop,
  }
  Object.assign(globalThis, { workbenchMark: mark })
}
