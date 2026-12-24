import { SETUP_ACTION, TOOL_LABEL, type Agent, type Result, type Row, type SetupAction, type SetupRequest, type Tool } from "@workbench/contracts"
import { run, SetupFailure, type Completed } from "@workbench/programs"

import { settle } from "./failure.ts"
import type { AgentCommand, AgentHost } from "./host.ts"
import type { InstalledAgents } from "./installed-agents.ts"

/** Where an optional tool works: one agent's profile on this computer. */
export interface AgentProfile {
  readonly agent: Agent
  readonly host: AgentHost
  /** Finds this agent. Nothing comes back when it isn't installed. */
  find(signal: AbortSignal): Promise<AgentCommand | undefined>
}

export interface ToolStep extends AgentProfile {
  readonly signal: AbortSignal
  readonly operationId: string
  readonly planId: string | undefined
  report(row: Row): void
}

type ToolAction = (step: ToolStep) => Promise<Row>

/** These only look, so they can look again when an update got in their way. */
const READING: ReadonlySet<SetupAction> = new Set([SETUP_ACTION.probe, SETUP_ACTION.test])

/** The actions a tool has. A missing one is neither offered nor run. */
export type ToolActions = Readonly<Partial<Record<SetupAction, ToolAction>>>

/** An optional tool that lives inside one agent profile. */
export class ProfileTool {
  readonly tool: Tool
  readonly supported: readonly SetupAction[]
  readonly #actions: ReadonlyMap<string, ToolAction>
  readonly #host: AgentHost
  readonly #agents: InstalledAgents

  constructor(tool: Tool, actions: ToolActions, host: AgentHost, agents: InstalledAgents) {
    this.tool = tool
    this.#actions = new Map(Object.entries(actions))
    this.supported = [...Object.values(SETUP_ACTION).filter(action => this.#actions.has(action)), SETUP_ACTION.cancel]
    this.#host = host
    this.#agents = agents
  }

  run({ action, operationId, planId, profile }: SetupRequest, signal: AbortSignal, report: (row: Row) => void): Promise<Result<Row>> {
    const act = this.#actions.get(action)
    if (!act) throw new Error(`${this.tool} was asked to ${action}`)
    const { agent } = profile
    const find = (until: AbortSignal) => this.#agents.find(agent, until)
    const step = () => act({ agent, host: this.#host, find, signal, operationId, planId, report })
    return settle(() => READING.has(action) ? this.#agents.read(agent, signal, step) : step())
  }
}

/** Runs an agent command that prints JSON. */
export async function readJson(command: AgentCommand, args: readonly string[], signal: AbortSignal): Promise<unknown> {
  const { code, stdout } = await run({ ...command, args }, signal)
  if (code !== 0) throw unreadable()
  try {
    return JSON.parse(stdout)
  } catch {
    throw unreadable()
  }
}

/** Runs an agent command that changes its profile. What it prints can name private paths, so the reason doesn't repeat it. */
export async function change(command: AgentCommand, args: readonly string[], reason: string, signal: AbortSignal, input?: string): Promise<Completed> {
  const completed = await run({ ...command, args }, signal, input)
  if (completed.code !== 0) throw new SetupFailure("uncertain", reason, "retry")
  return completed
}

/** The agent whose profile the tool needs. */
export async function requireAgent({ agent, find }: Pick<AgentProfile, "agent" | "find">, signal: AbortSignal): Promise<AgentCommand> {
  const command = await find(signal)
  if (!command) throw new SetupFailure("unsupported", `Install ${TOOL_LABEL[agent]} first.`, "retry")
  return command
}

function unreadable(): SetupFailure {
  return new SetupFailure("invalid", "The agent's settings couldn't be read.", "retry")
}
