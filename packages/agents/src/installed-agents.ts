import { AGENT, type Agent } from "@workbench/contracts"
import type { Environment } from "@workbench/programs"

import { claudeCommand } from "./claude-code/probe.ts"
import { findCodex } from "./codex/probe.ts"
import type { AgentCommand, AgentHost } from "./host.ts"
import { unlessAborted } from "./unless-aborted.ts"

/**
 * Finds the agents the way the member's shell does. An update takes its agent's program away for a moment, and that isn't
 * a missing agent. So everything that asks an agent shares one of these.
 */
export class InstalledAgents {
  readonly #host: AgentHost
  readonly #updates = new Map<Agent, Promise<void>>()

  constructor(host: AgentHost) {
    this.#host = host
  }

  /** One update at a time for each agent. */
  update(agent: Agent, start: () => Promise<void>): Promise<void> {
    const running = this.#updates.get(agent)
    if (running) return running
    const update = start().finally(() => this.#updates.delete(agent))
    this.#updates.set(agent, update)
    return update
  }

  /** Waits for an update only when the program is away. `env` is another shell's than the one that Workbench asked. */
  async find(agent: Agent, signal: AbortSignal, env?: Environment): Promise<AgentCommand | undefined> {
    const before = this.#updates.get(agent)
    const command = await this.#look(agent, signal, env)
    const update = this.#updates.get(agent) ?? before
    if (command || !update) return command
    await unlessAborted(update.catch(() => undefined), signal)
    return this.#look(agent, signal, env)
  }

  /**
   * Asks an agent something that changes nothing. A program that goes away while it is asked can fail or give a wrong
   * answer, so an answer counts only when no update got in the way. Otherwise the agent is asked once more.
   */
  async read<T>(agent: Agent, signal: AbortSignal, ask: () => Promise<T>): Promise<T> {
    const before = this.#updates.get(agent)
    const [asked] = await Promise.allSettled([ask()])
    const update = this.#updates.get(agent)
    const disturbed = (before ?? update) !== undefined && !signal.aborted
      && (asked.status === "rejected" || update !== before || !await this.#look(agent, signal))
    if (disturbed && await this.find(agent, signal)) return ask()
    if (asked.status === "rejected") throw asked.reason
    return asked.value
  }

  #look(agent: Agent, signal: AbortSignal, env?: Environment): Promise<AgentCommand | undefined> {
    switch (agent) {
      case AGENT.claudeCode:
        return claudeCommand(this.#host, signal, env)
      case AGENT.codex:
        return findCodex(this.#host, signal, env)
    }
  }
}
