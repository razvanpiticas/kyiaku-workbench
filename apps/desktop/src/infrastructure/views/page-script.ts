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

/** Where a control is, or why it can't be used. */
export type Aim = { readonly x: number, readonly y: number } | "stale" | "hidden" | "disabled"
export type Typed = "done" | "stale" | "hidden" | "disabled" | "unsupported"

export interface PageScript {
  read(reading: number, limits: ScreenLimits): ScreenText
  position(): PagePosition
  aim(reading: number, index: number): Aim
  type(reading: number, index: number, text: string): Typed
  /** Why no picture may be taken: a field for a password, code or card, or an embedded page that can't be looked into. */
  unfit(): "secret" | "unknown" | undefined
}

/**
 * Runs in a world of its own inside the page: it sees the page's elements, but no script of the page sees it. It is sent
 * there as text, so it can use nothing from outside. Agents never choose what runs.
 */
export function installPageScript(): void {
  const ROLES = ["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemradio", "menuitemcheckbox",
    "option", "combobox", "textbox", "searchbox", "slider", "treeitem"]
  const CONTROL = ["a[href]", "button", "input", "textarea", "select", "summary", "[contenteditable='']", "[contenteditable=true]",
    ...ROLES.map(role => `[role=${role}]`)].join()
  const TEXT_INPUTS = ["text", "search", "email", "url", "tel", "number"]
  const SECRET = /\b(current-password|new-password|one-time-code|cc-[a-z-]+)\b/
  const EMBEDDED = "iframe,frame,object,embed"
  const SILENT = ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]
  const MAX_NAME = 200
  let found: { reading: number, elements: Element[] } = { reading: 0, elements: [] }

  const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim()

  const isSecret = (element: Element) => element.matches("input,textarea") && (
    element.getAttribute("type") === "password"
    || SECRET.test(element.getAttribute("autocomplete") ?? "")
    || getComputedStyle(element).getPropertyValue("-webkit-text-security") !== "none")

  /** The middle of the part that lies in the window, if nothing covers it there. */
  const spot = (element: Element, rects: DOMRectList): { x: number, y: number } | undefined => {
    for (const rect of rects) {
      const [left, top] = [Math.max(rect.left, 0), Math.max(rect.top, 0)]
      const [right, bottom] = [Math.min(rect.right, innerWidth), Math.min(rect.bottom, innerHeight)]
      if (right <= left || bottom <= top) continue
      const point = { x: (left + right) / 2, y: (top + bottom) / 2 }
      const hit = document.elementFromPoint(point.x, point.y)
      if (hit && (element.contains(hit) || hit.contains(element))) return point
    }
    return undefined
  }
  const isDrawn = (element: Element) =>
    element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })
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

  const nameOf = (element: Element) => {
    const labelledBy = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
      .map(id => document.getElementById(id)?.textContent).join(" ")
    const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
    const labels = field ? [...element.labels ?? []].map(label => label.textContent).join(" ") : ""
    const own = !field && element instanceof HTMLElement ? element.innerText : ""
    const names = [
      element.getAttribute("aria-label"), labelledBy, labels, own, element.getAttribute("title"),
      element.getAttribute("placeholder"), element.querySelector("img[alt]")?.getAttribute("alt"),
    ]
    return (names.map(clean).find(Boolean) ?? "").slice(0, MAX_NAME)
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
    if (element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && TEXT_INPUTS.includes(element.type))) {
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
        // A card that is a link may hold buttons of its own.
        const holdsControls = node.querySelector(CONTROL) !== null
        const name = holdsControls ? clean(node.getAttribute("aria-label")) : nameOf(node)
        const parts = [`e${reading}-${elements.length}`, roleOf(node), JSON.stringify(name), ...stateOf(node)]
        elements.push(node)
        put(`[${parts.join(" ")}]`, node)
        if (!holdsControls) return
      }
      for (const child of node.childNodes) visit(child)
    }
    visit(document.body)
    found = { reading, elements }
    return { text, complete }
  }

  const take = (reading: number, index: number): Element | "stale" | "disabled" => {
    const element = found.reading === reading ? found.elements[index] : undefined
    if (!element?.isConnected || isSecret(element)) return "stale"
    return isDisabled(element) ? "disabled" : element
  }
  const bringIntoView = (element: Element) => {
    if (!seen(element)) element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" })
    return seen(element)
  }

  const page: PageScript = {
    read,
    position: () => {
      let scroller = document.elementFromPoint(innerWidth / 2, innerHeight / 2)
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) {
        scroller = scroller.parentElement
      }
      const { scrollTop, scrollHeight } = scroller ?? document.scrollingElement ?? document.documentElement
      return {
        address: `${location.origin}${location.pathname}${location.search}`,
        title: document.title, width: innerWidth, height: innerHeight, scrollTop: Math.round(scrollTop), scrollHeight,
      }
    },
    aim: (reading, index) => {
      const element = take(reading, index)
      return typeof element === "string" ? element : bringIntoView(element) ?? "hidden"
    },
    type: (reading, index, text) => {
      const element = take(reading, index)
      if (typeof element === "string") return element
      if (!(element instanceof HTMLElement)) return "unsupported"
      const field = element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && TEXT_INPUTS.includes(element.type))
      if (!field && !element.isContentEditable) return "unsupported"
      if (field && element.readOnly) return "disabled"
      if (!bringIntoView(element)) return "hidden"
      element.focus()
      // The page may have moved the keyboard somewhere else, such as into a password field.
      if (document.activeElement !== element) return "unsupported"
      if (field) element.select()
      else getSelection()?.selectAllChildren(element)
      // To the page this is typing, so its own checks and its undo work.
      if (text) return document.execCommand("insertText", false, text) ? "done" : "unsupported"
      document.execCommand("delete")
      return "done"
    },
    unfit: () => unfit(document),
  }
  Object.assign(globalThis, { workbenchPage: page })
}
