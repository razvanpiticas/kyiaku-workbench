import type { Agent, AgentState, Result, Session } from "@workbench/contracts"

import type { Console, ConsoleWatcher } from "../application/editor/agent-tabs-ports.ts"
import type { Questions } from "../application/questions.ts"
import type { Sessions } from "../application/sessions.ts"
import type { Terminals, TerminalWatcher } from "../application/terminals.ts"

/** What the console is made of. */
export interface ConsoleParts {
  readonly sessions: Pick<Sessions, "state" | "open" | "select" | "watch">
  readonly terminals: Pick<Terminals, "hand" | "watch">
  readonly questions: Pick<Questions, "isOpen" | "watch">
}

/** The console's tabs for the video editor. Until it follows them, there are none. */
export class EditorConsole implements Console {
  readonly #watchers = new Set<ConsoleWatcher>()
  #parts: ConsoleParts | undefined
  #unwatch: readonly (() => void)[] = []

  follow(parts: ConsoleParts): void {
    this.#parts = parts
    const changed = () => { for (const watcher of this.#watchers) watcher.changed() }
    const terminals: TerminalWatcher = {
      told: (tab: string, state: AgentState) => { for (const watcher of this.#watchers) watcher.told(tab, state) },
      typed: (tab: string, data: string) => { for (const watcher of this.#watchers) watcher.typed(tab, data) },
    }
    this.#unwatch = [parts.sessions.watch(changed), parts.questions.watch(changed), parts.terminals.watch(terminals)]
    changed()
  }

  get tabs(): readonly Session[] {
    return this.#parts?.sessions.state.sessions ?? []
  }

  asks(tab: string): boolean {
    return this.#parts?.questions.isOpen(tab) ?? false
  }

  open(agent: Agent): Promise<Result<Session>> {
    return this.#followed().sessions.open({ agent })
  }

  select(tab: string): void {
    this.#followed().sessions.select(tab)
  }

  hand(tab: string, data: string): void {
    this.#followed().terminals.hand(tab, data)
  }

  watch(watcher: ConsoleWatcher): () => void {
    this.#watchers.add(watcher)
    return () => { this.#watchers.delete(watcher) }
  }

  dispose(): void {
    for (const stop of this.#unwatch) stop()
  }

  #followed(): ConsoleParts {
    if (!this.#parts) throw new Error("The console isn't there yet")
    return this.#parts
  }
}
