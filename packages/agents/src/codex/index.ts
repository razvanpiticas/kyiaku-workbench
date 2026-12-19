import { AGENT } from "@workbench/contracts"

import type { AgentProvider } from "../agent-adapter.ts"
import { signInToCodex } from "./auth.ts"
import { codexPrerequisites, prepareCodex } from "./install.ts"
import { probeCodex } from "./probe.ts"

export const codex: AgentProvider = {
  tool: AGENT.codex,
  prerequisites: codexPrerequisites,
  probe: probeCodex,
  prepare: prepareCodex,
  signInMethods: [],
  signIn: signInToCodex,
  // Without this Codex leaves a server running after the session and hands it to the next one.
  launchArguments: ["--no-daemon"],
}
