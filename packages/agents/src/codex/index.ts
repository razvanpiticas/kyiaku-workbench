import { AGENT } from "@workbench/contracts"

import type { AgentProvider } from "../agent-adapter.ts"
import { signInToCodex } from "./auth.ts"
import { codexPrerequisites, prepareCodex } from "./install.ts"
import { connectCodex, startsCodexSession } from "./launch.ts"
import { probeCodex } from "./probe.ts"
import { unattendedCodex } from "./unattended.ts"

export const codex: AgentProvider = {
  tool: AGENT.codex,
  prerequisites: codexPrerequisites,
  probe: probeCodex,
  prepare: prepareCodex,
  signInMethods: [],
  signIn: signInToCodex,
  startsSession: startsCodexSession,
  connect: connectCodex,
  unattended: () => unattendedCodex,
}
