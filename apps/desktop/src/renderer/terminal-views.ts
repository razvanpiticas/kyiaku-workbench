import type { HostEvent } from "@workbench/contracts"
import { FitAddon } from "@xterm/addon-fit"
import { Terminal, type ITheme } from "@xterm/xterm"

const SCROLLBACK = 5000
/** JetBrains Mono is 1.32 high by itself, which makes the 1.48 of the design. */
const LINE_HEIGHT = 1.12
const apple = navigator.platform.startsWith("Mac")
const windows = navigator.platform.startsWith("Win")

/** Holds every terminal outside React, so its program keeps drawing while the member looks at another screen. */
class TerminalViews {
  readonly #views = new Map<string, TerminalView>()
  /** The terminal of the session and of each row that signs in. */
  readonly #shown = new Map<string, string>()
  #fullscreen = false

  /** Draws output, and lets go of a terminal as soon as nothing shows it any more. */
  receive(event: HostEvent): void {
    switch (event.type) {
      case "output":
        this.#view(event.terminal).write(event.data)
        return
      case "session":
        this.#replace("session", event.session.id)
        if (event.session.exitCode !== undefined) this.#view(event.session.id).end()
        return
      case "row":
        this.#replace(`${event.profile.agent}/${event.row.tool}`, event.row.terminal)
        return
      case "window":
        this.#fullscreen = event.fullscreen
        return
      case "computer":
      case "settings":
      case "sites":
      case "device":
      case "receipts":
      case "trace":
        return
    }
  }

  /** Shows a terminal in this element until the returned function runs. */
  show(id: string, container: HTMLElement): () => void {
    return this.#view(id).show(container)
  }

  #view(id: string): TerminalView {
    const existing = this.#views.get(id)
    if (existing) return existing
    const view = new TerminalView(id, () => this.#fullscreen)
    this.#views.set(id, view)
    return view
  }

  #replace(place: string, id: string | undefined): void {
    const previous = this.#shown.get(place)
    if (previous === id) return
    if (previous !== undefined) {
      this.#views.get(previous)?.dispose()
      this.#views.delete(previous)
    }
    if (id === undefined) this.#shown.delete(place)
    else this.#shown.set(place, id)
  }
}

class TerminalView {
  readonly #id: string
  readonly #element = document.createElement("div")
  readonly #terminal = new Terminal({
    theme: theme(),
    fontFamily: variable("--mono"),
    fontWeightBold: 500,
    lineHeight: LINE_HEIGHT,
    scrollback: SCROLLBACK,
    minimumContrastRatio: 4.5,
    cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
    screenReaderMode: true,
    linkHandler: { activate: (_event, url) => void window.workbench.openLink(url) },
  })
  readonly #fit = new FitAddon()
  /** One letter wide, so it changes whenever the member or the window changes the text size. */
  readonly #ruler = document.createElement("i")

  constructor(id: string, fullscreen: () => boolean) {
    this.#id = id
    this.#element.className = "terminal"
    this.#ruler.className = "ruler"
    this.#element.append(this.#ruler)
    this.#terminal.loadAddon(this.#fit)
    this.#terminal.attachCustomKeyEventHandler(event =>
      // One press does one thing: in full screen Escape leaves it, and only the next one reaches the program.
      !this.#isClipboardKey(event) && !(event.key === "Escape" && fullscreen()))
    this.#terminal.onData(data => void window.workbench.writeInput(id, data))
    this.#terminal.onResize(({ cols, rows }) => void window.workbench.resize(id, { columns: cols, rows }))
  }

  write(data: string): void {
    this.#terminal.write(data, () => void window.workbench.acknowledge(this.#id, data.length))
  }

  /** Keeps the last output readable without a cursor that suggests more. */
  end(): void {
    this.#terminal.options.disableStdin = true
    this.#terminal.write("\x1b[?25l")
  }

  show(container: HTMLElement): () => void {
    container.append(this.#element)
    if (!this.#terminal.element) this.#terminal.open(this.#element)
    const fit = () => {
      this.#terminal.options.fontSize = Number.parseFloat(getComputedStyle(this.#element).fontSize)
      this.#fit.fit()
    }
    const observer = new ResizeObserver(fit)
    observer.observe(container)
    observer.observe(this.#ruler)
    this.#terminal.focus()
    return () => {
      observer.disconnect()
      this.#element.remove()
    }
  }

  dispose(): void {
    this.#terminal.dispose()
    this.#element.remove()
  }

  /** Leaves copy and paste to the browser, which the terminal then answers. Everything else goes to the program. */
  #isClipboardKey(event: KeyboardEvent): boolean {
    const key = event.key.toLowerCase()
    if (apple || event.altKey || !event.ctrlKey) return false
    if (key === "v") return event.shiftKey || windows
    if (key !== "c" || !this.#terminal.hasSelection() || !(event.shiftKey || windows)) return false
    // The browser has no copy shortcut with Shift.
    if (event.shiftKey && event.type === "keydown") document.execCommand("copy")
    return true
  }
}

function theme(): ITheme {
  return {
    background: variable("--base"),
    foreground: variable("--text"),
    cursor: variable("--text"),
    cursorAccent: variable("--base"),
    selectionBackground: variable("--selection"),
    scrollbarSliderBackground: variable("--split"),
    scrollbarSliderHoverBackground: variable("--strong"),
    scrollbarSliderActiveBackground: variable("--strong"),
  }
}

function variable(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

export const terminalViews = new TerminalViews()
