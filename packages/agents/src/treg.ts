import { AGENT, ROW_STATUS, TOOL, type Agent, type Row } from "@workbench/contracts"
import { z } from "zod"

import { SetupFailure } from "./failure.ts"
import { findAgent } from "./find-agent.ts"
import type { AgentHost } from "./host.ts"
import { readJson } from "./profile-tool.ts"
import { run, type AgentCommand } from "./process.ts"

const SERVER = "treg"
const PREREQUISITES = ["a Treg account"]
const codexServers = z.array(z.object({ name: z.string(), enabled: z.boolean(), auth_status: z.string() }))
const CODEX_SIGNED_IN: ReadonlySet<string> = new Set(["o_auth", "bearer_token"])

/** Reads the agent's own record of the hosted Treg server. It calls no Treg tool. */
export async function probeTreg(agent: Agent, host: AgentHost, signal: AbortSignal): Promise<Row> {
  const command = await findAgent(agent, host, signal)
  const connected = command !== undefined && await isConnected(agent, command, signal)
  return { tool: TOOL.treg, prerequisites: PREREQUISITES, status: connected ? ROW_STATUS.ready : ROW_STATUS.disconnected }
}

async function isConnected(agent: Agent, command: AgentCommand, signal: AbortSignal): Promise<boolean> {
  switch (agent) {
    case AGENT.claudeCode: {
      // Claude Code prints no JSON here. A missing server ends with code 1.
      const { code, stdout } = await run({ ...command, args: ["mcp", "get", SERVER] }, signal)
      return code === 0 && /^\s*Status:.*\bConnected\b/m.test(stdout)
    }
    case AGENT.codex: {
      const servers = codexServers.safeParse(await readJson(command, ["mcp", "list", "--json"], signal))
      if (!servers.success) throw new SetupFailure("invalid", "Codex's connections couldn't be read.", "retry")
      const server = servers.data.find(({ name }) => name === SERVER)
      return server !== undefined && server.enabled && CODEX_SIGNED_IN.has(server.auth_status)
    }
  }
}
