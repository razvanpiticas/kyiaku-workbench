import type { AgentState } from "@workbench/contracts"
import type { Terminal } from "@xterm/xterm"

import { asksOnScreen, failureOnScreen, isOfflineOnScreen, shortened } from "./failure-words.ts"
import { inputLine } from "./input-line.ts"
import { PROGRAM_STATUS, ProgramStatus, SUPPORTED, type Activity } from "./program-status.ts"

/** An agent draws its line in several pieces. It is read once nothing more came for this long. */
const DRAWN_MS = 100
/** One at work never stops to draw. Its line is read this often then. */
const DRAWING_MS = 500

interface Listeners {
  /** What the programs in the terminal do. */
  readonly activity: (activity: Activity | undefined) => void
  /** The same of an agent of Workbench, with what stands in its line. Told once for each change. */
  readonly state: (state: AgentState) => void
}

/** Reads in one terminal what its agent does and what stands in its line. */
export class AgentWatch {
  readonly #terminal: Terminal
  readonly #listeners: Listeners
  readonly #status: ProgramStatus
  #said: { readonly activity: Activity, readonly message?: string } | undefined
  #isAgent = false
  #told = ""
  #drawing: ReturnType<typeof setTimeout> | undefined
  /** Since when it draws what was not read yet. */
  #drawsSince: number | undefined

  constructor(terminal: Terminal, listeners: Listeners) {
    this.#terminal = terminal
    this.#listeners = listeners
    this.#status = new ProgramStatus(said => {
      this.#said = said
      listeners.activity(said?.activity)
      // The screen is only half drawn while this is heard.
      terminal.write("", () => this.#look())
    })
    terminal.parser.registerOscHandler(PROGRAM_STATUS, words => {
      if (this.#status.hear(words)) terminal.input(SUPPORTED, false)
      return true
    })
    terminal.onWriteParsed(() => this.#lookSoon())
  }

  /** Says whether an agent that is connected to Workbench works here now. */
  follow(isAgent: boolean): void {
    if (isAgent === this.#isAgent) return
    this.#isAgent = isAgent
    this.#told = ""
    // One that was ended from outside never took its last word back.
    if (!isAgent) this.#status.forget()
    this.#look()
  }

  stop(): void {
    this.#isAgent = false
    clearTimeout(this.#drawing)
  }

  #lookSoon(): void {
    if (!this.#isAgent) return
    clearTimeout(this.#drawing)
    this.#drawsSince ??= Date.now()
    this.#drawing = setTimeout(() => this.#look(), Math.max(0, Math.min(DRAWN_MS, this.#drawsSince + DRAWING_MS - Date.now())))
  }

  #look(): void {
    this.#drawsSince = undefined
    if (!this.#isAgent) return
    const { active } = this.#terminal.buffer
    const { holds, letters } = inputLine(active)
    const said = this.#said?.activity ?? null
    const activity = said === "working" && asksOnScreen(active) ? "waiting" : said
    const says = activity === "failed" ? this.#said?.message ?? failureOnScreen(active) : undefined
    const state: AgentState = {
      activity, says: says ? shortened(says) : null, isOffline: activity === "working" && isOfflineOnScreen(active), speaks: this.#status.speaks,
      line: holds, letters, takesPaste: this.#terminal.modes.bracketedPasteMode,
    }
    const now = JSON.stringify(state)
    if (now === this.#told) return
    this.#told = now
    this.#listeners.state(state)
  }
}
