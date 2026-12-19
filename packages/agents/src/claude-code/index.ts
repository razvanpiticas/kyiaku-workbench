import { AGENT } from "@workbench/contracts"

import type { AgentProvider } from "../agent-adapter.ts"
import { CLAUDE_SIGN_IN, signInToClaude } from "./auth.ts"
import { claudePrerequisites, prepareClaude } from "./install.ts"
import { launchClaude } from "./launch.ts"
import { probeClaude } from "./probe.ts"
import { updateClaude } from "./update.ts"

export const claudeCode: AgentProvider = {
  tool: AGENT.claudeCode,
  prerequisites: claudePrerequisites,
  probe: probeClaude,
  prepare: prepareClaude,
  signInMethods: CLAUDE_SIGN_IN,
  signIn: signInToClaude,
  launch: launchClaude,
  update: updateClaude,
}
