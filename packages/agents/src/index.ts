import { TOOL, type Tool } from "@workbench/contracts"

import { AgentAdapter } from "./agent-adapter.ts"
import { claudeCode } from "./claude-code/index.ts"
import { codex } from "./codex/index.ts"
import type { AgentHost } from "./host.ts"
import { InstalledAgents } from "./installed-agents.ts"
import { last30daysActions } from "./last30days.ts"
import { ProfileTool } from "./profile-tool.ts"
import { tregActions } from "./treg.ts"

export type { AgentAdapter, Connection, JoinedAgent, TypedCommand } from "./agent-adapter.ts"
export { findExecutable, readVariable } from "./executable.ts"
export { SetupFailure } from "./failure.ts"
export type { AgentHost, Environment } from "./host.ts"
export { verifyAppleTeam, verifyAuthenticode } from "./platform-signature.ts"
export { powershell } from "./powershell.ts"
export { run, stopTree, windowsLine, windowsShell, type Command, type Completed } from "./process.ts"
export { downloadVerified, fetchMetadata, removeLeftDownloads } from "./publisher.ts"
export { PAID_SERVERS } from "./treg-link.ts"
export { unlessAborted } from "./unless-aborted.ts"

export interface AgentTools {
  readonly agents: readonly AgentAdapter[]
  /** The optional tools kept in each agent's profile. */
  readonly profileTools: readonly ProfileTool[]
}

/** All of them come together, because an update of an agent concerns everything that asks this agent. */
export function createAgentTools(host: AgentHost): AgentTools {
  const installed = new InstalledAgents(host)
  return {
    agents: [claudeCode, codex].map(provider => new AgentAdapter(provider, host, installed)),
    profileTools: [
      new ProfileTool(TOOL.last30days, last30daysActions(), host, installed),
      new ProfileTool(TOOL.treg, tregActions, host, installed),
    ],
  }
}

/** Where each publisher explains a manual setup. */
export const SETUP_INSTRUCTIONS: Readonly<Partial<Record<Tool, string>>> = {
  [TOOL.claudeCode]: "https://code.claude.com/docs/en/setup",
  [TOOL.codex]: "https://learn.chatgpt.com/docs/codex/cli",
  [TOOL.last30days]: "https://github.com/mvanhorn/last30days-skill",
  [TOOL.treg]: "https://treg.to/",
}
