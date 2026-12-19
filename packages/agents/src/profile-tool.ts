import { SETUP_ACTION, type Agent, type Result, type Row, type SetupAction, type SetupRequest, type Tool } from "@workbench/contracts"

import { SetupFailure, settle } from "./failure.ts"
import type { AgentHost } from "./host.ts"
import { run, type AgentCommand } from "./process.ts"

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
