import type { HostEvent } from "@workbench/contracts"
import { FitAddon } from "@xterm/addon-fit"
import { Terminal, type ITheme } from "@xterm/xterm"
import { useSyncExternalStore } from "react"

import { AgentWatch } from "./agent-watch.ts"
import type { Activity } from "./program-status.ts"

export type { Activity } from "./program-status.ts"

const SCROLLBACK = 5000
/** JetBrains Mono is 1.32 high by itself, which makes the 1.48 of the design. */
const LINE_HEIGHT = 1.12
const apple = navigator.platform.startsWith("Mac")
const windows = navigator.platform.startsWith("Win")

/** Holds every terminal outside React, so its program keeps drawing while the member looks at another screen. */
class TerminalViews {
  readonly #views = new Map<string, TerminalView>()
  /** The terminal of each row that signs in. */
  readonly #shown = new Map<string, string>()
  /** The terminals of the console's tabs. */
  #sessions: readonly string[] = []
  /** What the programs in the terminals say about themselves. */
  #activity: ReadonlyMap<string, Activity> = new Map()
  readonly #watchers = new Set<() => void>()
  #fullscreen = false

  /** Draws output, and lets go of a terminal as soon as nothing shows it any more. */
  receive(event: HostEvent): void {
    switch (event.type) {
      case "output":
        this.#view(event.terminal).write(event.data)
        return
      case "sessions":
        for (const id of this.#sessions) if (!event.sessions.some(session => session.id === id)) this.#remove(id)
        this.#sessions = event.sessions.map(({ id }) => id)
        for (const { id, agent, exitCode } of event.sessions) {
          if (exitCode !== undefined) this.#view(id).end()
          if (agent) this.#view(id).followAgent(true)
          else this.#views.get(id)?.followAgent(false)
        }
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
      case "questions":
      case "trace":
      case "shells":
      case "update":
        return
    }
  }

  /** True when the agent of a terminal said that it has nothing to do. One that never says anything may be at work. */
  isAtRest(id: string): boolean {
    const activity = this.#activity.get(id)
    return activity === "resting" || activity === "failed"
  }

  focus(id: string): void {
    this.#views.get(id)?.focus()
  }

  get activity(): ReadonlyMap<string, Activity> {
    return this.#activity
  }

  watch(watcher: () => void): () => void {
    this.#watchers.add(watcher)
    return () => this.#watchers.delete(watcher)
  }

  /** Shows a terminal in this element until the returned function runs. */
  show(id: string, container: HTMLElement): () => void {
    return this.#view(id).show(container)
  }

  #view(id: string): TerminalView {
    const existing = this.#views.get(id)
    if (existing) return existing
    const view = new TerminalView(id, () => this.#fullscreen, activity => this.#report(id, activity))
    this.#views.set(id, view)
    return view
  }

  #report(id: string, activity: Activity | undefined): void {
    if (this.#activity.get(id) === activity) return
    const next = new Map(this.#activity)
    if (activity) next.set(id, activity)
    else next.delete(id)
    this.#activity = next
    for (const watcher of this.#watchers) watcher()
  }

  #remove(id: string): void {
    this.#views.get(id)?.dispose()
    this.#views.delete(id)
    this.#report(id, undefined)
  }

  #replace(place: string, id: string | undefined): void {
    const previous = this.#shown.get(place)
    if (previous === id) return
    if (previous !== undefined) this.#remove(previous)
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
  readonly #agent: AgentWatch

  constructor(id: string, fullscreen: () => boolean, report: (activity: Activity | undefined) => void) {
    this.#id = id
    this.#agent = new AgentWatch(this.#terminal, { activity: report, state: state => void window.workbench.agentState(id, state) })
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

  focus(): void {
    this.#terminal.focus()
  }

  /** Says whether an agent of Workbench works in this terminal now. */
  followAgent(isThere: boolean): void {
    this.#agent.follow(isThere)
  }

  /** Keeps the last output readable without a cursor that suggests more. */
  end(): void {
    this.#terminal.options.disableStdin = true
    this.#terminal.write("\x1b[?25l")
  }

  show(container: HTMLElement): () => void {
    container.append(this.#element)
    if (!this.#terminal.element) {
      this.#terminal.open(this.#element)
      this.#takeInsertedText()
    }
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
    this.#agent.stop()
    this.#terminal.dispose()
    this.#element.remove()
  }

  /** The emoji panel and some input methods bring text without a key or a composition. xterm drops it for screen readers. */
  #takeInsertedText(): void {
    const { textarea } = this.#terminal
    if (!textarea) throw new Error("The terminal has no input")
    // What a key types arrives here as well, right after its own event, and xterm already passed it on. A key that is
    // still down says nothing, because the panel that a shortcut opens may take its release.
    let typed = false
    textarea.addEventListener("keypress", event => { typed = !event.defaultPrevented }, { capture: true })
    textarea.addEventListener("keydown", event => {
      if (event.key !== "Process") return
      // An input method took the key. xterm looks for its text until the same moment.
      typed = true
      setTimeout(() => { typed = false })
    }, { capture: true })
    textarea.addEventListener("input", event => {
      if (event instanceof InputEvent && event.inputType === "insertText" && event.data && !event.isComposing && !typed) this.#terminal.input(event.data)
      typed = false
    })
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

/** What each terminal's program does, by the id of the terminal. */
export function useActivity(): ReadonlyMap<string, Activity> {
  return useSyncExternalStore(watcher => terminalViews.watch(watcher), () => terminalViews.activity)
}
