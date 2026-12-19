import { AGENT } from "@workbench/contracts"

import type { AgentProvider } from "../agent-adapter.ts"
import { signInToCodex } from "./auth.ts"
import { codexPrerequisites, prepareCodex } from "./install.ts"
import { launchCodex } from "./launch.ts"
import { probeCodex } from "./probe.ts"

export const codex: AgentProvider = {
  tool: AGENT.codex,
  prerequisites: codexPrerequisites,
  probe: probeCodex,
  prepare: prepareCodex,
  signInMethods: [],
  signIn: signInToCodex,
  launch: launchCodex,
}
