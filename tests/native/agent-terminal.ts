import { createRequire } from "node:module"
import { join } from "node:path"

import type { AgentState, Session } from "@workbench/contracts"
import type * as xterm from "@xterm/xterm"

import { startProgram } from "../../apps/desktop/src/infrastructure/pty.ts"
import type { Console, ConsoleWatcher } from "../../apps/desktop/src/application/editor/agent-tabs-ports.ts"
import { AgentTabs } from "../../apps/desktop/src/application/editor/agent-tabs.ts"
import { AgentWork } from "../../apps/desktop/src/application/editor/agent-work.ts"
import type { TerminalProgram } from "../../apps/desktop/src/application/terminals.ts"
import { AgentWatch } from "../../apps/desktop/src/renderer/agent-watch.ts"
import { inputLine, type InputLine } from "../../apps/desktop/src/renderer/input-line.ts"
import { PROGRAM_STATUS, type Activity } from "../../apps/desktop/src/renderer/program-status.ts"
import { DESKTOP, expect } from "../e2e/workbench.ts"

const { Terminal: Screen } = createRequire(join(DESKTOP, "package.json"))("@xterm/xterm") as typeof xterm

const SIZE = { columns: 100, rows: 34 }
/** The colours that a terminal in the dark window answers for its text, its ground and its cursor. */
const COLOURS = [[10, "ffff/f3f3/dddd"], [11, "1414/1414/1515"], [12, "ffff/f3f3/dddd"]] as const
/** Rows above the cursor that a recorded screen keeps. */
const ROWS_ABOVE = 5

/** A screen as an agent drew it, with escape sequences around what is dim or inverse. */
export interface RecordedScreen {
  readonly name: string
  readonly cursor: readonly [column: number, row: number]
  readonly rows: readonly string[]
  readonly line: InputLine
}

/** A real agent in the terminal of a tab: Workbench's own pseudoterminal, xterm, what it reads there and how it hands over a line, without the window. */
export class AgentTerminal {
  readonly #terminal = new Screen({ cols: SIZE.columns, rows: SIZE.rows, allowProposedApi: true, screenReaderMode: true })
  readonly #program: TerminalProgram
  activity: Activity | undefined
  /** Everything that the agent said of itself, in the words of the protocol. */
  readonly said: string[] = []
  readonly ended: Promise<number>
  /** What the main process hears of the agent. */
  state: AgentState | undefined
  readonly #tabs: AgentTabs
  readonly #work = new AgentWork({ reports: { standing: () => undefined, lost: () => undefined }, pages: { isOpen: () => false, wasLeftSince: () => false, leadsTo: () => "Elsewhere" }, changed: () => undefined })
  readonly #tab = crypto.randomUUID()

  constructor(file: string, args: readonly string[], start: { readonly cwd: string, readonly env: Readonly<Record<string, string>> }) {
    const session: Session = { id: this.#tab, shell: { id: "none", label: "none", connects: true }, folder: start.cwd, agent: { tool: "claude-code", run: crypto.randomUUID() } }
    const watchers = new Set<ConsoleWatcher>()
    const console: Console = {
      tabs: [session], asks: () => false, select: () => undefined, open: () => Promise.reject(new Error("There is one tab")), hand: (_tab, data) => this.type(data),
      watch: watcher => {
        watchers.add(watcher)
        return () => { watchers.delete(watcher) }
      },
    }
    this.#tabs = new AgentTabs({ console, work: this.#work, changed: () => undefined })
    const watch = new AgentWatch(this.#terminal, {
      activity: activity => { this.activity = activity },
      state: state => {
        this.state = state
        for (const watcher of watchers) watcher.told(session.id, state)
      },
    })
    watch.follow(true)
    const { parser } = this.#terminal
    // Heard before the watch, which then takes it.
    parser.registerOscHandler(PROGRAM_STATUS, words => {
      this.said.push(words)
      return false
    })
    for (const [code, colour] of COLOURS) parser.registerOscHandler(code, asked => {
      if (asked === "?") this.#terminal.input(`\x1b]${code};rgb:${colour}\x1b\\`, false)
      return true
    })
    const ended = Promise.withResolvers<number>()
    this.ended = ended.promise
    this.#program = startProgram({ file, args, ...start }, SIZE, { output: data => this.#terminal.write(data), ended: ended.resolve })
    this.#terminal.onData(data => this.type(data))
  }

  get line(): InputLine {
    return inputLine(this.#terminal.buffer.active)
  }

  /** What stands on the screen, as one text. */
  get text(): string {
    const { active } = this.#terminal.buffer
    return Array.from({ length: SIZE.rows }, (_, at) => active.getLine(active.baseY + at)?.translateToString(true) ?? "").join("\n")
  }

  type(data: string): void {
    this.#program.write(data)
  }

  paste(words: string): void {
    expect(this.#terminal.modes.bracketedPasteMode).toBe(true)
    this.type(`\x1b[200~${words}\x1b[201~`)
  }

  /** Hands over one line, as the page of a project has it done. */
  async hand(words: string): Promise<void> {
    const [tab] = this.#tabs.list({ page: "Looks" }).tabs
    expect(await this.#tabs.send(tab?.id ?? "", words)).toBe("Sent")
  }

  /** Stops it, as the page of a project has it done while the agent works there. */
  async interrupt(withinMs: number): Promise<void> {
    const [projectId, runId] = [crypto.randomUUID(), crypto.randomUUID()]
    this.#work.heard(this.#tab, { tool: "start_run", request: {}, isRefused: false, answer: { id: runId, editProject: { id: projectId } } })
    this.#tabs.stop(runId)
    await this.until("resting", withinMs)
  }

  async until(activity: Activity, timeout = 30_000): Promise<void> {
    await expect.poll(() => this.activity, { intervals: [10], timeout }).toBe(activity)
  }

  /** Waits until a page would hear that the agent takes a request. */
  async free(): Promise<void> {
    await expect.poll(() => this.#tabs.list({ page: "Looks" }).tabs, { intervals: [10] }).toMatchObject([{ state: "Ready", hasUnsentText: false }])
  }

  record(name: string): RecordedScreen {
    const { active } = this.#terminal.buffer
    const first = Math.max(0, active.cursorY - ROWS_ABOVE)
    const rows = Array.from({ length: SIZE.rows - first }, (_, at) => this.#marked(active.baseY + first + at))
    return { name, cursor: [active.cursorX, active.cursorY - first], rows, line: this.line }
  }

  async stop(): Promise<void> {
    this.#tabs.dispose()
    this.#program.stop()
    await this.ended
    this.#terminal.dispose()
  }

  #marked(at: number): string {
    const row = this.#terminal.buffer.active.getLine(at)
    let text = "", last = ""
    for (let column = 0; column < (row?.length ?? 0); column += 1) {
      const cell = row?.getCell(column)
      if (!cell || cell.getWidth() === 0) continue
      const marks = [cell.isDim() ? "2" : "", cell.isInverse() ? "7" : ""].filter(Boolean).join(";")
      if (marks !== last) text += `\x1b[0${marks && `;${marks}`}m`
      last = marks
      text += cell.getChars() || " "
    }
    // Blanks at the end say nothing, unless the cursor is drawn there.
    return (last ? `${text}\x1b[0m` : text).trimEnd()
  }
}
