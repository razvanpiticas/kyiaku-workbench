import type { Named } from "../../application/page-driver.ts"

export interface Hit {
  readonly element: Element
  /** The exact words, for something that was named by them. */
  readonly range?: Range
}

/** What both scripts of Workbench know about a page. */
export interface PageFinder {
  /** Selects everything that a member can press or fill in. */
  readonly control: string
  clean(text: string | null | undefined): string
  isDrawn(element: Element): boolean
  isSecret(element: Element): boolean
  /** The middle of the part that lies in the window, if nothing covers it there. */
  spot(element: Element, rects: DOMRectList): { x: number, y: number } | undefined
  nameOf(element: Element): string
  /** Everything that fits, from the top of the page. */
  hits(named: Named): Hit[]
  pick(named: Named): Hit | "missing" | "several"
  /** Calls this one element in a way that finds it again after the site drew its page anew. */
  callOf(hit: Hit, named?: Named): Named
}

/** Runs inside the page and is sent there as text, so it can use nothing from outside. */
export function createPageFinder(): PageFinder {
  const ROLES = ["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemradio", "menuitemcheckbox",
    "option", "combobox", "textbox", "searchbox", "slider", "treeitem"]
  const control = ["a[href]", "button", "input", "textarea", "select", "summary", "[contenteditable='']", "[contenteditable=true]",
    ...ROLES.map(role => `[role=${role}]`)].join()
  const LABELLED = "[aria-label],[aria-labelledby],img[alt],h1,h2,h3,h4,h5,h6,th,label,legend,caption"
  const SECRET = /\b(current-password|new-password|one-time-code|cc-[a-z-]+)\b/
  /** They hold no words of the page, or words that the member doesn't see as text. */
  const WORDLESS = ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "INPUT", "TEXTAREA", "SELECT", "IFRAME", "OBJECT", "svg"]
  /** Stands between two blocks of text, so no words reach from one into the next. */
  const END_OF_BLOCK = "\u0000"
  const MAX_NAME = 200
  const CLIPPING = /auto|scroll|hidden|clip/

  const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim()

  const isSecret = (element: Element) => element.matches("input,textarea") && (
    element.getAttribute("type") === "password"
    || SECRET.test(element.getAttribute("autocomplete") ?? "")
    || getComputedStyle(element).getPropertyValue("-webkit-text-security") !== "none")

  /** The part of the window that no scrolling area around the element cuts off. */
  const clipOf = (element: Element) => {
    const clip = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
    for (let area = element.parentElement; area && area !== document.body && area !== document.documentElement; area = area.parentElement) {
      const style = getComputedStyle(area)
      const edge = area.getBoundingClientRect()
      const [left, top] = [edge.left + area.clientLeft, edge.top + area.clientTop]
      if (CLIPPING.test(style.overflowX)) Object.assign(clip, { left: Math.max(clip.left, left), right: Math.min(clip.right, left + area.clientWidth) })
      if (CLIPPING.test(style.overflowY)) Object.assign(clip, { top: Math.max(clip.top, top), bottom: Math.min(clip.bottom, top + area.clientHeight) })
      if (style.position === "fixed") break
    }
    return clip
  }

  const spot = (element: Element, rects: DOMRectList): { x: number, y: number } | undefined => {
    const clip = clipOf(element)
    for (const rect of rects) {
      const [left, top] = [Math.max(rect.left, clip.left), Math.max(rect.top, clip.top)]
      const [right, bottom] = [Math.min(rect.right, clip.right), Math.min(rect.bottom, clip.bottom)]
      if (right <= left || bottom <= top) continue
      const point = { x: (left + right) / 2, y: (top + bottom) / 2 }
      const hit = document.elementFromPoint(point.x, point.y)
      if (hit && (element.contains(hit) || hit.contains(element))) return point
    }
    return undefined
  }
  const isDrawn = (element: Element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
  /** What lies behind an open dialog is hidden from the member's reader too. */
  const isThere = (element: Element) => {
    const { width, height } = element.getBoundingClientRect()
    return width > 0 && height > 0 && isDrawn(element) && !element.closest("[aria-hidden=true]")
  }

  const nameOf = (element: Element) => {
    const label = clean(element.getAttribute("aria-label"))
    // A card that is a link may hold buttons of its own, and their names aren't its name.
    if (element.matches(control) && element.querySelector(control) !== null) return label
    const labelledBy = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
      .map(id => document.getElementById(id)?.textContent).join(" ")
    const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
    const labels = field ? [...element.labels ?? []].map(one => one.textContent).join(" ") : ""
    const own = !field && element instanceof HTMLElement ? element.innerText : ""
    const names = [
      label, labelledBy, labels, own, element.getAttribute("title"), element.getAttribute("placeholder"),
      element.getAttribute("alt"), element.querySelector("img[alt]")?.getAttribute("alt"),
    ]
    return (names.map(clean).find(Boolean) ?? "").slice(0, MAX_NAME)
  }

  /** The same name first, then the same letters in any case, then a name that only holds the words. */
  const byName = (words: string): Hit[] => {
    const wanted = words.toLowerCase()
    for (const kind of [control, LABELLED]) {
      const named = [...document.querySelectorAll(kind)].filter(isThere).map(element => [element, nameOf(element)] as const)
      for (const fits of [(name: string) => name === words, (name: string) => name.toLowerCase() === wanted, (name: string) => name.toLowerCase().includes(wanted)]) {
        const found = named.filter(([, name]) => fits(name))
        if (found.length > 0) return found.map(([element]) => ({ element }))
      }
    }
    return []
  }

  const byText = (words: string): Hit[] => {
    const pieces: { at: number, node: Text }[] = []
    let text = ""
    let block: Element | null = null
    const visit = (node: Node) => {
      if (node instanceof Text) {
        if (!node.data.trim()) {
          text += node.data && " "
          return
        }
        let home = node.parentElement
        while (home && getComputedStyle(home).display.startsWith("inline")) home = home.parentElement
        if (home !== block) text += END_OF_BLOCK
        block = home
        pieces.push({ at: text.length, node })
        text += node.data
        return
      }
      if (!(node instanceof Element) || WORDLESS.includes(node.tagName) || node.ariaHidden === "true" || !isDrawn(node)) return
      for (const child of node.childNodes) visit(child)
    }
    visit(document.body)
    const pattern = new RegExp(words.split(" ").map(word => word.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&")).join("\\s+"), "gi")
    const matches = [...text.matchAll(pattern)]
    const exact = matches.filter(([match]) => clean(match) === words)
    return (exact.length > 0 ? exact : matches).flatMap(({ 0: match, index }) => {
      const end = index + match.length
      const [first, last] = [pieces.findLast(({ at }) => at <= index), pieces.findLast(({ at }) => at < end)]
      if (!first || !last) return []
      const range = document.createRange()
      range.setStart(first.node, index - first.at)
      range.setEnd(last.node, Math.min(end - last.at, last.node.length))
      const inside = range.commonAncestorContainer
      const element = inside instanceof Element ? inside : inside.parentElement
      return element && range.getClientRects().length > 0 ? [{ element, range }] : []
    })
  }

  const hits = ({ by, words }: Named): Hit[] => {
    switch (by) {
      case "name": return byName(clean(words))
      case "text": return byText(clean(words))
      case "record": return [...document.querySelectorAll(`[data-entity="${CSS.escape(words)}"]`)].filter(isThere).map(element => ({ element }))
      case "place": return [...document.querySelectorAll(words)].filter(isThere).map(element => ({ element }))
    }
  }

  const pick = (named: Named): Hit | "missing" | "several" => {
    const found = hits(named)
    const [only, ...others] = named.nth === undefined ? found : found.slice(named.nth - 1, named.nth)
    if (!only) return "missing"
    if (others.length === 0) return only
    // Sites repeat their links and buttons in menus. The one that the member sees is the one that is meant.
    const [seen, ...more] = found.filter(({ element, range }) => spot(element, (range ?? element).getClientRects()))
    return seen && more.length === 0 ? seen : "several"
  }

  /** The way from the nearest id, or from the page, down to an element. */
  const placeOf = (element: Element): string => {
    if (element === document.body) return "body"
    if (element.id && document.querySelectorAll(`#${CSS.escape(element.id)}`).length === 1) return `#${CSS.escape(element.id)}`
    const parent = element.parentElement
    if (!parent) return element.localName
    return `${placeOf(parent)}>:nth-child(${[...parent.children].indexOf(element) + 1})`
  }

  const callOf = (hit: Hit, named?: Named): Named => {
    const name = named ?? { by: "name", words: nameOf(hit.element) }
    if (name.words) {
      const nth = hits(name).findIndex(({ element, range }) => element === hit.element
        && (!range || !hit.range || range.compareBoundaryPoints(Range.START_TO_START, hit.range) === 0))
      if (nth >= 0) return { by: name.by, words: name.words, nth: nth + 1 }
    }
    return { by: "place", words: placeOf(hit.element) }
  }

  return { control, clean, isDrawn, isSecret, spot, nameOf, hits, pick, callOf }
}
