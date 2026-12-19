import { TOOL, type Tool } from "@workbench/contracts"

import { AgentAdapter } from "./agent-adapter.ts"
import { claudeCode } from "./claude-code/index.ts"
import { codex } from "./codex/index.ts"
import type { AgentHost } from "./host.ts"
import { probeLast30days } from "./last30days.ts"
import { ProfileTool } from "./profile-tool.ts"
import { probeTreg } from "./treg.ts"

export { SetupFailure } from "./failure.ts"
export type { AgentHost, Environment } from "./host.ts"
export { run, windowsShell, type Command } from "./process.ts"
export { removeLeftDownloads } from "./publisher.ts"

export function createAgents(host: AgentHost): AgentAdapter[] {
  return [new AgentAdapter(claudeCode, host), new AgentAdapter(codex, host)]
}

/** The optional tools kept in each agent's profile. */
export function createProfileTools(host: AgentHost): ProfileTool[] {
  return [
    new ProfileTool(TOOL.last30days, probeLast30days, host),
    new ProfileTool(TOOL.treg, probeTreg, host),
  ]
}

/** Where each publisher explains a manual setup. */
export const SETUP_INSTRUCTIONS: Readonly<Partial<Record<Tool, string>>> = {
  [TOOL.claudeCode]: "https://code.claude.com/docs/en/setup",
  [TOOL.codex]: "https://learn.chatgpt.com/docs/codex/cli",
  [TOOL.last30days]: "https://github.com/mvanhorn/last30days-skill",
  [TOOL.treg]: "https://treg.to/",
}
