import type { AgentState, TerminalSize } from "@workbench/contracts"

export interface TerminalCommand {
  readonly file: string
  /** Windows gives a program one line, and some programs read it in their own way. */
  readonly args: readonly string[] | string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly cwd: string
}

export interface TerminalProgram {
  write(data: string): void
  resize(size: TerminalSize): void
  pause(): void
  resume(): void
  /** Closes the terminal and everything in it. The end still arrives through `ended`. */
  stop(): void
}

interface ProgramEvents {
  output(data: string): void
  ended(exitCode: number): void
}

/** Starts a command behind a pseudoterminal. */
export type StartProgram = (command: TerminalCommand, size: TerminalSize, events: ProgramEvents) => TerminalProgram

/** Output the window may have waiting before the program is paused, and when it continues. */
export const MAX_WAITING = 256 * 1024
const ENOUGH_DRAWN = 64 * 1024

interface OpenTerminal {
  readonly program: TerminalProgram
  waiting: number
  paused: boolean
}

/** What happens in the terminals, beside what the programs print. */
export interface TerminalWatcher {
  /** The member typed. */
  typed(terminal: string, data: string): void
  /** The window read what an agent does there. */
  told(terminal: string, state: AgentState): void
}

/** The programs running in terminals the member sees. */
export class Terminals {
  readonly #start: StartProgram
  readonly #publish: (terminal: string, data: string) => void
  readonly #open = new Map<string, OpenTerminal>()
  readonly #watchers = new Set<TerminalWatcher>()
  /** A new terminal starts at the size of the last one, so the program rarely has to draw twice. */
  #size: TerminalSize = { columns: 80, rows: 24 }

  constructor(start: StartProgram, publish: (terminal: string, data: string) => void) {
    this.#start = start
    this.#publish = publish
  }

  /** Resolves with the exit code. Aborting closes the terminal, and rejects once it is gone. */
  async run(id: string, command: TerminalCommand, signal: AbortSignal): Promise<number> {
    signal.throwIfAborted()
    if (this.#open.has(id)) throw new Error(`Terminal ${id} is already open`)
    let finish: (exitCode: number) => void = () => undefined
    const ended = new Promise<number>(resolve => { finish = resolve })
    const program = this.#start(command, this.#size, {
      output: data => this.#output(id, data),
      ended: finish,
    })
    this.#open.set(id, { program, waiting: 0, paused: false })
    const stop = () => program.stop()
    signal.addEventListener("abort", stop, { once: true })
    try {
      const exitCode = await ended
      signal.throwIfAborted()
      return exitCode
    } finally {
      signal.removeEventListener("abort", stop)
      this.#open.delete(id)
    }
  }

  /** What the member types. The program may have ended meanwhile, so a closed terminal ignores input. */
  write(id: string, data: string): void {
    this.hand(id, data)
    for (const watcher of this.#watchers) watcher.typed(id, data)
  }

  /** What Workbench types for the member. */
  hand(id: string, data: string): void {
    this.#open.get(id)?.program.write(data)
  }

  /** Takes what the window read in the terminal of an agent. */
  tell(id: string, state: AgentState): void {
    for (const watcher of this.#watchers) watcher.told(id, state)
  }

  watch(watcher: TerminalWatcher): () => void {
    this.#watchers.add(watcher)
    return () => { this.#watchers.delete(watcher) }
  }

  resize(id: string, size: TerminalSize): void {
    this.#size = size
    this.#open.get(id)?.program.resize(size)
  }

  acknowledge(id: string, characters: number): void {
    const terminal = this.#open.get(id)
    if (!terminal) return
    terminal.waiting = Math.max(0, terminal.waiting - characters)
    if (!terminal.paused || terminal.waiting > ENOUGH_DRAWN) return
    terminal.paused = false
    terminal.program.resume()
  }

  #output(id: string, data: string): void {
    const terminal = this.#open.get(id)
    this.#publish(id, data)
    if (!terminal) return
    terminal.waiting += data.length
    if (terminal.paused || terminal.waiting <= MAX_WAITING) return
    terminal.paused = true
    terminal.program.pause()
  }
}
