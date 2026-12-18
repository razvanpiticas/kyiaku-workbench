import { SETUP_ACTION, type Agent, type Result, type Row, type SetupAction, type SetupRequest, type Tool } from "@workbench/contracts"

import { findClaude } from "./claude-code/probe.ts"
import { findCodex } from "./codex/probe.ts"
import { SetupFailure, settle } from "./failure.ts"
import type { AgentHost } from "./host.ts"
import { run, type Command } from "./process.ts"

export type AgentCommand = Omit<Command, "args">

/** Finds the agent whose profile holds the tool. */
export async function findAgent(agent: Agent, host: AgentHost, signal: AbortSignal): Promise<AgentCommand | undefined> {
  switch (agent) {
    case "claude-code": {
      const env = await host.environment(signal)
      const file = await findClaude(env)
      return file === undefined ? undefined : { file, env, cwd: host.neutralFolder }
    }
    case "codex":
      return findCodex(host, signal)
  }
}

/** Runs an agent command that prints JSON. */
export async function readJson(command: AgentCommand, args: readonly string[], signal: AbortSignal): Promise<unknown> {
  const { code, stdout } = await run({ ...command, args }, signal)
  if (code !== 0) throw new SetupFailure("invalid", "The agent's settings couldn't be read.", "retry")
  try {
    return JSON.parse(stdout)
  } catch {
    throw new SetupFailure("invalid", "The agent's settings couldn't be read.", "retry")
  }
}

type Probe = (agent: Agent, host: AgentHost, signal: AbortSignal) => Promise<Row>

/** An optional tool that lives inside one agent profile. */
export class ProfileTool {
  readonly tool: Tool
  readonly supported: readonly SetupAction[] = [SETUP_ACTION.probe, SETUP_ACTION.cancel]
  readonly #probe: Probe
  readonly #host: AgentHost

  constructor(tool: Tool, probe: Probe, host: AgentHost) {
    this.tool = tool
    this.#probe = probe
    this.#host = host
  }

  run(request: SetupRequest, signal: AbortSignal): Promise<Result<Row>> {
    if (request.action !== SETUP_ACTION.probe) throw new Error(`${this.tool} was asked to ${request.action}`)
    return settle(() => this.#probe(request.profile.agent, this.#host, signal))
  }
}
