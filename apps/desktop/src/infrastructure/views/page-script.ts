import type { ControlProblem, Named, Target } from "../../application/page-driver.ts"
import type { Hit, PageFinder } from "./page-finder.ts"

/** What one look at the page found. */
export interface ScreenText {
  readonly text: string
  /** False when the limits left something out. */
  readonly complete: boolean
}

export interface ScreenLimits {
  readonly bytes: number
  readonly handles: number
}

export interface PagePosition {
  readonly address: string
  readonly title: string
  readonly width: number
  readonly height: number
  readonly scrollTop: number
  readonly scrollHeight: number
}

type Problem = ControlProblem

export interface PageScript {
  read(reading: number, limits: ScreenLimits): ScreenText
  position(): PagePosition
  /** Where it is, once it lies in the window. */
  aim(target: Target): { readonly x: number, readonly y: number } | Problem
  type(target: Target, text: string): "done" | Problem
  /** Brings it into view, and calls it in a way that finds it again later. */
  locate(target: Target): Named | Problem
  scroll(deltaY: number): void
  /** True while the keyboard is in a field for a password, code or card. */
  guarded(): boolean
  /** Resolves once the page drew what it has. */
  drawn(): Promise<void>
  /** Why no picture may be taken: a field for a password, code or card, or an embedded page that can't be looked into. */
  unfit(): "secret" | "unknown" | undefined
}

/**
 * Runs in a world of its own inside the page: it sees the page's elements, but no script of the page sees it. It is sent
 * there as text, so it can use nothing from outside. Agents never choose what runs.
 */
export function installPageScript({ control: CONTROL, clean, isDrawn, isSecret, spot, nameOf, pick, callOf }: PageFinder): void {
  const TEXT_INPUTS = ["text", "search", "email", "url", "tel", "number"]
  /** Chromium takes their value only as a whole, in one exact form. */
  const WHOLE_INPUTS = ["date", "time", "datetime-local", "month", "week", "range", "color"]
  const EMBEDDED = "iframe,frame,object,embed"
  const SILENT = ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]
  let found: { reading: number, elements: Element[] } = { reading: 0, elements: [] }

  const seen = (element: Element) => isDrawn(element) ? spot(element, element.getClientRects()) : undefined

  /** True if any part may be in a picture. What covers it isn't asked, because it may leave a part free. */
  const inPicture = (element: Element) => {
    const { innerWidth: width, innerHeight: height } = element.ownerDocument.defaultView ?? window
    return isDrawn(element) && [...element.getClientRects()].some(rect =>
      rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 && rect.left < width && rect.top < height)
  }
  /** Looks into embedded pages and the components of a page too. Those of another site stay closed to everybody. */
  const unfit = (root: Document | ShadowRoot): "secret" | "unknown" | undefined => {
    for (const element of root.querySelectorAll("*")) {
      if (isSecret(element) && inPicture(element)) return "secret"
      let inside: Document | ShadowRoot | null = element.shadowRoot
      if (element.matches(EMBEDDED) && inPicture(element)) {
        const page = "contentDocument" in element ? element.contentDocument as Document | null : null
        if (page?.contentType !== "text/html") return "unknown"
        inside = page
      }
      const found = inside && unfit(inside)
      if (found) return found
    }
    return undefined
  }

  const roleOf = (element: Element) => {
    const role = element.getAttribute("role")
    if (role) return role
    if (element instanceof HTMLAnchorElement) return "link"
    if (element instanceof HTMLInputElement) {
      return ["checkbox", "radio", "button", "submit", "range", "file"].includes(element.type) ? element.type : "field"
    }
    if (element instanceof HTMLTextAreaElement || (element instanceof HTMLElement && element.isContentEditable)) return "field"
    return element instanceof HTMLSelectElement ? "select" : "button"
  }
  const isDisabled = (element: Element) => element.matches(":disabled") || element.closest("[aria-disabled=true]") !== null
  const stateOf = (element: Element) => {
    const has = (name: string) => element.getAttribute(name) === "true"
    const state: string[] = []
    if (element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && [...TEXT_INPUTS, ...WHOLE_INPUTS].includes(element.type))) {
      state.push(`value=${JSON.stringify(element.value)}`)
    }
    if (element instanceof HTMLSelectElement) state.push(`value=${JSON.stringify(clean(element.selectedOptions[0]?.textContent))}`)
    if (element.matches("input:checked") || has("aria-checked")) state.push("checked")
    if (has("aria-selected") || has("aria-pressed") || element.hasAttribute("aria-current")) state.push("selected")
    if (has("aria-expanded")) state.push("expanded")
    if (isDisabled(element)) state.push("disabled")
    return state
  }

  /** The words of a text that lie in the window. A long text may reach far beyond it. */
  const wordsOnScreen = (node: Text, element: Element) => {
    const range = document.createRange()
    range.selectNodeContents(node)
    const all = range.getBoundingClientRect()
    if (all.bottom <= 0 || all.top >= innerHeight || all.right <= 0 || all.left >= innerWidth) return ""
    if (all.top >= 0 && all.bottom <= innerHeight) return spot(element, range.getClientRects()) ? node.data : ""
    const words: string[] = []
    for (const { 0: word, index } of node.data.matchAll(/\S+/g)) {
      range.setStart(node, index)
      range.setEnd(node, index + word.length)
      const rects = range.getClientRects()
      if ((rects[0]?.top ?? 0) >= innerHeight) break
      if (spot(element, rects)) words.push(word)
    }
    return words.join(" ")
  }

  const read = (reading: number, limits: { bytes: number, handles: number }) => {
    const elements: Element[] = []
    const encoder = new TextEncoder()
    let text = ""
    let room = limits.bytes
    let complete = true
    let block: Element | null = null
    const put = (words: string, owner: Element) => {
      const cleaned = clean(words)
      if (!cleaned || !complete) return
      let home: Element | null = owner
      while (home && getComputedStyle(home).display.startsWith("inline")) home = home.parentElement
      const row = home?.closest("tr")
      const gap = !text ? "" : home === block ? " " : row && row === block?.closest("tr") ? " | " : "\n"
      const level = home === block ? undefined : /^H([1-6])$/.exec(home?.tagName ?? "")?.[1]
      const piece = `${gap}${level ? `${"#".repeat(Number(level))} ` : ""}${cleaned}`
      const size = encoder.encode(piece).length
      if (size > room) {
        complete = false
        return
      }
      room -= size
      text += piece
      block = home
    }
    const visit = (node: Node) => {
      if (!complete) return
      if (node instanceof Text) {
        if (node.parentElement && node.data.trim()) put(wordsOnScreen(node, node.parentElement), node.parentElement)
        return
      }
      if (!(node instanceof Element) || SILENT.includes(node.tagName) || !isDrawn(node)) return
      // Long lists have thousands of rows outside the window.
      const { top, left, bottom, right, width, height } = node.getBoundingClientRect()
      if (width > 0 && height > 0 && (bottom <= 0 || right <= 0 || top >= innerHeight || left >= innerWidth)) return
      if (node instanceof HTMLIFrameElement) {
        if (seen(node)) put("[embedded page]", node)
        return
      }
      if (node.matches(CONTROL)) {
        if (!seen(node)) return
        if (isSecret(node)) {
          put("[secret field]", node)
          return
        }
        if (elements.length >= limits.handles) {
          complete = false
          return
        }
        const parts = [`e${reading}-${elements.length}`, roleOf(node), JSON.stringify(nameOf(node)), ...stateOf(node)]
        elements.push(node)
        put(`[${parts.join(" ")}]`, node)
        if (node.querySelector(CONTROL) === null) return
      }
      for (const child of node.childNodes) visit(child)
    }
    visit(document.body)
    found = { reading, elements }
    return { text, complete }
  }

  const take = (target: Target): Hit | Problem => {
    if ("by" in target) {
      const hit = pick(target)
      return typeof hit !== "string" && isSecret(hit.element) ? "secret" : hit
    }
    const element = found.reading === target.reading ? found.elements[target.index] : undefined
    return !element?.isConnected || isSecret(element) ? "stale" : { element }
  }
  const bringIntoView = ({ element, range }: Hit) => {
    const where = () => isDrawn(element) ? spot(element, (range ?? element).getClientRects()) : undefined
    const at = where()
    if (at) return at
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" })
    return where()
  }

  /** What scrolls at the middle of the window, and can go on in this direction. */
  const scrollerAt = (deltaY = 0) => {
    const canScroll = (area: Element) => area.scrollHeight > area.clientHeight
      && (deltaY === 0 || (deltaY < 0 ? area.scrollTop > 0 : area.scrollTop + area.clientHeight < area.scrollHeight - 1))
    let scroller = document.elementFromPoint(innerWidth / 2, innerHeight / 2)
    while (scroller && !(canScroll(scroller) && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement
    return scroller ?? document.scrollingElement ?? document.documentElement
  }

  const page: PageScript = {
    read,
    position: () => {
      const { scrollTop, scrollHeight } = scrollerAt()
      return {
        address: `${location.origin}${location.pathname}${location.search}`,
        title: document.title, width: innerWidth, height: innerHeight, scrollTop: Math.round(scrollTop), scrollHeight,
      }
    },
    aim: target => {
      const hit = take(target)
      if (typeof hit === "string") return hit
      return isDisabled(hit.element) ? "disabled" : bringIntoView(hit) ?? "hidden"
    },
    type: (target, text) => {
      const hit = take(target)
      if (typeof hit === "string") return hit
      const { element } = hit
      if (isDisabled(element)) return "disabled"
      if (!(element instanceof HTMLElement)) return "unsupported"
      const isWhole = element instanceof HTMLInputElement && WHOLE_INPUTS.includes(element.type)
      const field = isWhole || element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && TEXT_INPUTS.includes(element.type))
      if (!field && !element.isContentEditable) return "unsupported"
      if (field && element.readOnly) return "disabled"
      if (!bringIntoView(hit)) return "hidden"
      element.focus()
      // The page may have moved the keyboard somewhere else, such as into a password field.
      if (document.activeElement !== element) return "unsupported"
      if (isWhole) {
        const before = element.value
        element.value = text
        if (text && !element.value) {
          element.value = before
          return "format"
        }
        for (const type of ["input", "change"]) element.dispatchEvent(new Event(type, { bubbles: true }))
        return "done"
      }
      if (field) element.select()
      else getSelection()?.selectAllChildren(element)
      // To the page this is typing, so its own checks and its undo work.
      if (text) return document.execCommand("insertText", false, text) ? "done" : "unsupported"
      document.execCommand("delete")
      return "done"
    },
    locate: target => {
      const hit = take(target)
      if (typeof hit === "string") return hit
      return bringIntoView(hit) ? callOf(hit, "by" in target ? target : undefined) : "hidden"
    },
    scroll: deltaY => scrollerAt(deltaY).scrollBy({ top: deltaY, behavior: "instant" }),
    guarded: () => document.activeElement !== null && isSecret(document.activeElement),
    drawn: () => new Promise(resolve => {
      // A page that nobody sees draws no frames.
      const late = setTimeout(resolve, 100)
      requestAnimationFrame(() => requestAnimationFrame(() => {
        clearTimeout(late)
        resolve()
      }))
    }),
    unfit: () => unfit(document),
  }
  Object.assign(globalThis, { workbenchPage: page })
}
