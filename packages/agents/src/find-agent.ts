import { AGENT, type Agent } from "@workbench/contracts"

import { claudeCommand } from "./claude-code/probe.ts"
import { findCodex } from "./codex/probe.ts"
import type { AgentHost } from "./host.ts"
import type { AgentCommand } from "./process.ts"

/** Finds an agent the way the member's shell does. */
export function findAgent(agent: Agent, host: AgentHost, signal: AbortSignal): Promise<AgentCommand | undefined> {
  switch (agent) {
    case AGENT.claudeCode:
      return claudeCommand(host, signal)
    case AGENT.codex:
      return findCodex(host, signal)
  }
}
