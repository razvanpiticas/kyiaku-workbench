import type { MarkStyleName } from "@workbench/contracts"

import type { Named } from "../../application/page-driver.ts"
import type { PageFinder } from "./page-finder.ts"
import type { PageGeometry, Part } from "./page-geometry.ts"

/** One mark of an agent. It is drawn on the page whose path it was made on, wherever the site moves its element. */
export interface AgentMark {
  readonly id: string
  readonly named: Named
  readonly style: MarkStyleName
  readonly path: string
}

/** What the page shows of a record: how many drawn elements carry its id, and where the middle of the only one is. */
export interface MarkReport {
  readonly matches: number
  readonly middle?: number
}

export interface MarkScript {
  /** Outlines the record from now on, and reports every change. `scroll` brings it into view the first time. */
  follow(entity: string, scroll: boolean, joined: boolean): void
  /** Draws or removes the line from the edge of the page to the record. */
  join(joined: boolean): void
  stop(): void
  /** Draws exactly these marks of agents from now on. Answers the ids of those that the member sees. */
  marks(marks: readonly AgentMark[]): string[]
}

/**
 * Runs in a world of its own inside the page and is sent there as text, so it can use nothing from outside. It finds a
 * record by its `data-entity` alone. Its drawing lies above the page, takes no clicks and changes no element of the site.
 */
export function installMarkScript(
  { clean, hits, pick }: PageFinder, { lineWidth, pixelAt, middleFrom, visiblePart, isSeen, seenBetween }: PageGeometry, color: string,
): void {
  const SVG = "http://www.w3.org/2000/svg"
  /** Something that a mark lost is looked for again at most this often while the page changes. */
  const SEARCH_MS = 150
  const report = (globalThis as unknown as { workbenchReport: (message: string) => void }).workbenchReport

  // A document keeps one drawing, whoever asks for it.
  const before = (globalThis as unknown as { workbenchMark?: MarkScript }).workbenchMark
  before?.stop()
  before?.marks([])

  let followed: { entity: string, scroll: boolean } | undefined
  let joined = false
  let last = ""
  let scheduled: (() => void) | undefined
  let watched = new Set<Element>()
  let marks: { mark: AgentMark, hit?: { element: Element, range?: Range | undefined } | undefined }[] = []
  let searched = 0

  const layer = document.createElement("div")
  const drawing = document.createElementNS(SVG, "svg")
  const outline = document.createElementNS(SVG, "path")
  const line = document.createElementNS(SVG, "path")
  const agents = document.createElementNS(SVG, "path")
  const fills = document.createElementNS(SVG, "path")
  layer.popover = "manual"
  layer.ariaHidden = "true"
  // Nothing of the site's own style may reach it.
  for (const [name, value] of Object.entries({
    all: "initial", position: "fixed", inset: "0", width: "100%", height: "100%", margin: "0", border: "0", padding: "0",
    background: "none", overflow: "hidden", "pointer-events": "none",
  })) layer.style.setProperty(name, value, "important")
  for (const [name, value] of [["width", "100%"], ["height", "100%"], ["fill", "none"], ["stroke", color]] as const) drawing.setAttribute(name, value)
  fills.setAttribute("fill", color)
  fills.setAttribute("fill-opacity", "0.22")
  fills.setAttribute("stroke", "none")
  drawing.append(fills, outline, agents, line)
  layer.attachShadow({ mode: "closed" }).append(drawing)

  /** Every drawn element that carries the id, unless something more important lies over it. */
  const find = (entity: string) => hits({ by: "record", words: entity }).map(({ element }) => element)

  /** Edges that are cut off stay open, so nothing is drawn beside a scrolling area or over the rest of the site. */
  const outlineOf = (element: Element, box: DOMRect | DOMRectReadOnly, part: Part) => {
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
    const box = element.getBoundingClientRect()
    const part = visiblePart(element)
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

  /** The lines of words, each as one box. */
  const linesOf = (rects: DOMRectList) => {
    const lines: DOMRect[] = []
    for (const rect of rects) {
      if (rect.width === 0 || rect.height === 0) continue
      const same = lines.find(({ top, bottom }) => rect.top < bottom && rect.bottom > top)
      if (!same) lines.push(DOMRect.fromRect(rect))
      else {
        const [left, top, right, bottom] = [Math.min(same.left, rect.left), Math.min(same.top, rect.top), Math.max(same.right, rect.right), Math.max(same.bottom, rect.bottom)]
        Object.assign(same, { x: left, y: top, width: right - left, height: bottom - top })
      }
    }
    return lines
  }

  /** The words of an element, or the element itself when it has none, such as a picture. */
  const wordsOf = (element: Element) => {
    if (!clean(element.textContent)) return element
    const range = document.createRange()
    range.selectNodeContents(element)
    return range
  }

  /** Draws one mark of an agent and answers whether the member sees any of it. */
  const drawMark = ({ mark: { style }, hit }: (typeof marks)[number], paths: { strokes: string[], fills: string[] }) => {
    if (!hit) return false
    const { element, range } = hit
    const boxes = style === "outline" ? [element.getBoundingClientRect()] : linesOf((range ?? wordsOf(element)).getClientRects())
    let isShown = false
    for (const box of boxes) {
      const part = visiblePart(element, box as DOMRect)
      if (part.right - part.left < 1 || part.bottom - part.top < 1) continue
      const y = middleFrom(pixelAt(Math.min(part.bottom + 1, box.bottom + 1)))
      const stretches = seenBetween(part.left, part.right, x => isSeen(element, part, x, (part.top + part.bottom) / 2))
      if (style === "outline") paths.strokes.push(outlineOf(element, box, part))
      for (const [from, to] of style === "outline" ? [] : stretches) {
        if (style === "underline") paths.strokes.push(`M${from} ${y}H${to}`)
        else paths.fills.push(`M${from} ${part.top}H${to}V${part.bottom}H${from}Z`)
      }
      isShown ||= stretches.length > 0
    }
    return isShown
  }

  /** Finds the element of a mark again when the site took it away or rewrote its words. */
  const refind = (now: number) => {
    let isMissing = false
    for (const entry of marks) {
      const { named, path } = entry.mark
      const { element, range } = entry.hit ?? {}
      const isRight = location.pathname === path && element?.isConnected && (!range || named.by !== "text" || clean(range.toString()).toLowerCase() === clean(named.words).toLowerCase())
      if (isRight) continue
      entry.hit = undefined
      if (location.pathname !== path) continue
      isMissing = true
      if (now < searched + SEARCH_MS) continue
      const hit = pick(named)
      if (typeof hit !== "string") entry.hit = hit
    }
    if (isMissing && now >= searched + SEARCH_MS) searched = now
    return isMissing
  }

  const update = (): string[] => {
    const matches = followed ? find(followed.entity) : []
    const only = matches.length === 1 ? matches[0] : undefined
    if (only && followed?.scroll) {
      followed.scroll = false
      bringIntoView(only)
    }
    const isMissing = refind(Date.now())
    const elements = new Set([...only ? [only] : [], ...marks.flatMap(({ hit }) => hit ? [hit.element] : [])])
    for (const element of watched) if (!elements.has(element)) sizes.unobserve(element)
    for (const element of elements) if (!watched.has(element)) sizes.observe(element)
    watched = elements
    const part = only && visiblePart(only)
    const middle = only && part && middleOf(only, part)
    const paths = { strokes: [] as string[], fills: [] as string[] }
    const shown = marks.filter(entry => drawMark(entry, paths)).map(({ mark: { id } }) => id)
    const isFollowed = only !== undefined && part !== undefined && middle !== undefined
    drawing.setAttribute("stroke-width", String(lineWidth() / devicePixelRatio))
    agents.setAttribute("stroke-width", String(2 * lineWidth() / devicePixelRatio))
    outline.setAttribute("d", isFollowed ? outlineOf(only, only.getBoundingClientRect(), part) : "")
    line.setAttribute("d", isFollowed && joined ? `M0 ${middle}H${(pixelAt(part.left) + lineWidth()) / devicePixelRatio}` : "")
    agents.setAttribute("d", paths.strokes.join(""))
    fills.setAttribute("d", paths.fills.join(""))
    if (isFollowed || shown.length > 0) {
      if (!layer.isConnected) {
        document.documentElement.append(layer)
        layer.showPopover()
      }
    } else layer.remove()
    // Something that came back later is drawn then.
    if (isMissing) setTimeout(schedule, SEARCH_MS)
    if (followed) {
      const message = JSON.stringify({ matches: matches.length, ...(middle !== undefined && { middle }) })
      if (message !== last) {
        last = message
        report(message)
      }
    }
    return shown
  }

  /** Any number of changes costs one look per frame. A hidden page draws no frames. */
  const schedule = () => {
    if (scheduled || (!followed && marks.length === 0)) return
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
  let isWatching = false

  /** Follows the page while anything is drawn on it. */
  const watch = (isNeeded: boolean) => {
    if (isNeeded === isWatching) return
    isWatching = isNeeded
    if (isNeeded) {
      changes.observe(document, { childList: true, subtree: true, attributes: true, characterData: true })
      sizes.observe(document.documentElement)
      if (document.body) sizes.observe(document.body)
    } else {
      scheduled?.()
      scheduled = undefined
      changes.disconnect()
      sizes.disconnect()
      watched = new Set()
      layer.remove()
    }
    const listen = isNeeded ? addEventListener : removeEventListener
    for (const name of MOVES) listen.call(document, name, schedule, true)
    listen.call(document, "visibilitychange", reportAgain)
    listen.call(window, "resize", reportAgain)
    // The marks of agents belong to one path, and a site may change it without changing anything else.
    listen.call(navigation, "currententrychange", schedule)
  }

  const stop = () => {
    if (!followed) return
    followed = undefined
    watch(marks.length > 0)
    schedule()
  }

  const mark: MarkScript = {
    follow: (entity, scroll, isJoined) => {
      followed = { entity, scroll }
      joined = isJoined
      last = ""
      watch(true)
      schedule()
    },
    join: isJoined => {
      joined = isJoined
      schedule()
    },
    stop,
    marks: next => {
      const kept = new Map(marks.map(entry => [entry.mark.id, entry]))
      marks = next.map(one => ({ mark: one, ...kept.get(one.id)?.hit && { hit: kept.get(one.id)?.hit } }))
      searched = 0
      watch(followed !== undefined || marks.length > 0)
      if (!isWatching) return []
      scheduled?.()
      scheduled = undefined
      return update()
    },
  }
  Object.assign(globalThis, { workbenchMark: mark })
}
