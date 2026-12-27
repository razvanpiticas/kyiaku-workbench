import type { AgentState } from "@workbench/contracts"

const ESCAPE = "\x1b"
const CTRL_C = "\x03"
/** What a terminal sends for a key that types nothing, for the mouse, or as its own answer to the program. */
const SEQUENCE = new RegExp([
  `${ESCAPE}[\\]P_^X].*?(?:\\x07|${ESCAPE}\\\\)`, `${ESCAPE}\\[[0-?]*[ -/]*[@-~]`, `${ESCAPE}O.`, `${ESCAPE}.?`,
].join("|"), "gs")
const PRINTABLE = /[^\p{Cc}]/u

/**
 * Whether the line of an agent holds something that nobody sent. What the screen shows decides it. Where that can't be read,
 * the member's keys do: then a line counts as full once too often rather than once too rarely.
 */
export class UnsentText {
  #line: AgentState["line"] = "Unread"
  #hasTyped = false

  get holdsText(): boolean {
    return this.#line === "Text" || (this.#line === "Unread" && this.#hasTyped)
  }

  drawn(line: AgentState["line"]): void {
    this.#line = line
  }

  /**
   * @param isAtRest Only then Ctrl+C clears the line. At work it stops the agent and leaves the line alone.
   * @returns Whether the member typed at all, and not their terminal alone.
   */
  typed(data: string, isAtRest: boolean): boolean {
    // What was pasted stays, without the marks around it.
    const text = data.replace(SEQUENCE, "")
    if (isAtRest && text.includes(CTRL_C)) this.#hasTyped = false
    if (PRINTABLE.test(text)) this.#hasTyped = true
    return text !== ""
  }

  /** The agent began to work, so it took what stood in its line. */
  began(): void {
    this.#hasTyped = false
  }
}
