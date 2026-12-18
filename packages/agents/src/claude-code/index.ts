import { AGENT } from "@workbench/contracts"

import type { AgentProvider } from "../agent-adapter.ts"
import { claudePrerequisites, prepareClaude } from "./install.ts"
import { probeClaude } from "./probe.ts"

export const claudeCode: AgentProvider = {
  tool: AGENT.claudeCode,
  prerequisites: claudePrerequisites,
  probe: probeClaude,
  prepare: prepareClaude,
}
