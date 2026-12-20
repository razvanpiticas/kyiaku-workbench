import {
  ROW_STATUS, SETUP_ACTION, TOOL_LABEL,
  type Agent, type Result, type Row, type SessionLink, type SetupAction, type SetupRequest, type SignInMethod,
} from "@workbench/contracts"

import { settle, SetupFailure, unsupported } from "./failure.ts"
import { currentPlatform, type AgentHost, type Platform } from "./host.ts"
import type { InstalledAgents } from "./installed-agents.ts"
import type { AgentCommand, Command } from "./process.ts"
import { ReviewedInstall, type PreparedInstall } from "./reviewed-install.ts"
import { runInTerminal } from "./terminal-step.ts"

/** What a check reads from the computer. */
export type AgentState = Omit<Row, "prerequisites" | "signInMethods">

export interface SignInOption extends SignInMethod {
  /** What the agent's own command calls it. */
  readonly argument: string
}

export interface SignInRequest {
  readonly host: AgentHost
  readonly signal: AbortSignal
  /** Set when the agent has several methods. */
  readonly method: string | undefined
  /** Shows the command's terminal beside the agent's row until it ends. */
  runInTerminal(command: Command): Promise<void>
}

export interface LaunchRequest {
  readonly host: AgentHost
  readonly command: AgentCommand
  readonly link: SessionLink
  readonly signal: AbortSignal
}

/** What differs between agents. */
export interface AgentProvider {
  readonly tool: Agent
  /** What the agent needs on this system, installed or not. */
  prerequisites(platform: Platform): string[]
  /** Reads the state of an agent that is there. */
  probe(host: AgentHost, command: AgentCommand, signal: AbortSignal): Promise<AgentState>
  /** Resolves and verifies the publisher's metadata. Changes nothing on the computer. */
  prepare(host: AgentHost, platform: Platform, signal: AbortSignal, version?: string): Promise<PreparedInstall>
  /** Empty when the provider's own page offers every choice. */
  readonly signInMethods: readonly SignInOption[]
  signIn(request: SignInRequest): Promise<void>
  /** The interactive session: the link to its own tools, and no other connection to the products. The profile stays as it is. */
  launch(request: LaunchRequest): Promise<Command>
  /** Brings the agent up to date apart from its sessions, for one that would otherwise do it inside them. Resolves at the end. */
  update?(host: AgentHost, signal: AbortSignal, began: () => void): Promise<void>
}

export class AgentAdapter {
  readonly tool: Agent
  readonly supported: readonly SetupAction[] = [
    SETUP_ACTION.probe, SETUP_ACTION.preview, SETUP_ACTION.install, SETUP_ACTION.cancel, SETUP_ACTION.signIn, SETUP_ACTION.test,
  ]
  readonly #provider: AgentProvider
  readonly #host: AgentHost
  readonly #agents: InstalledAgents
  readonly #installation: ReviewedInstall

  constructor(provider: AgentProvider, host: AgentHost, agents: InstalledAgents) {
    this.tool = provider.tool
    this.#provider = provider
    this.#host = host
    this.#agents = agents
    this.#installation = new ReviewedInstall({
      probe: signal => this.#probe(signal),
      prepare: (signal, version) => provider.prepare(host, requirePlatform(), signal, version),
    })
  }

  run(request: SetupRequest, signal: AbortSignal, report: (row: Row) => void): Promise<Result<Row>> {
    return settle(() => {
      switch (request.action) {
        case SETUP_ACTION.probe:
          return this.#probe(signal)
        case SETUP_ACTION.preview:
          return this.#installation.preview(signal)
        case SETUP_ACTION.install:
          return this.#installation.install(request.planId, signal, report)
        case SETUP_ACTION.signIn:
          return this.#signIn(request, signal, report)
        case SETUP_ACTION.test:
          return this.#test(signal)
        default:
          throw new Error(`${this.tool} was asked to ${request.action}`)
      }
    })
  }

  /** Checks the agent again, reports what it found and answers the verified program that starts an interactive session. */
  launch(link: SessionLink, signal: AbortSignal, report: (row: Row) => void): Promise<Result<Command>> {
    return settle(async () => {
      const row = await this.#probe(signal)
      report(row)
      const { status } = row
      const command = await this.#agents.find(this.tool, signal)
      if (status === ROW_STATUS.missing || !command) {
        throw new SetupFailure("unsupported", `${TOOL_LABEL[this.tool]} isn't installed any more.`, "review")
      }
      if (status !== ROW_STATUS.ready) {
        throw signedOut(this.tool)
      }
      return this.#provider.launch({ host: this.#host, command, link, signal })
    })
  }

  /** The signal gives up only the question whether there is an update to make, and `began` hears that there is one. */
  async update(signal: AbortSignal, began: () => void): Promise<void> {
    const { update } = this.#provider
    if (update) await this.#agents.update(this.tool, () => update(this.#host, signal, began))
  }

  async #probe(signal: AbortSignal): Promise<Row> {
    const platform = currentPlatform()
    const state = await this.#read(signal)
    const methods = this.#provider.signInMethods.map(({ id, label }) => ({ id, label }))
    return {
      ...state,
      prerequisites: platform ? this.#provider.prerequisites(platform) : [],
      ...(state.status === ROW_STATUS.installed && methods.length > 1 && { signInMethods: methods }),
    }
  }

  #read(signal: AbortSignal): Promise<AgentState> {
    return this.#agents.read(this.tool, signal, async () => {
      const command = await this.#agents.find(this.tool, signal)
      return command ? this.#provider.probe(this.#host, command, signal) : { tool: this.tool, status: ROW_STATUS.missing }
    })
  }

  async #test(signal: AbortSignal): Promise<Row> {
    const row = await this.#probe(signal)
    if (row.status === ROW_STATUS.installed) throw signedOut(this.tool)
    return row
  }

  async #signIn({ operationId, signInMethod }: SetupRequest, signal: AbortSignal, report: (row: Row) => void): Promise<Row> {
    const before = await this.#probe(signal)
    // The member may have signed in from a terminal since the row was drawn.
    if (before.status !== ROW_STATUS.installed) return before
    const { signInMethods: _, ...row } = before
    await this.#provider.signIn({
      host: this.#host,
      signal,
      method: signInMethod,
      runInTerminal: command => runInTerminal({ host: this.#host, operationId, signal, row, report }, command),
    })
    const after = await this.#probe(signal)
    if (after.status !== ROW_STATUS.ready) {
      throw new SetupFailure("denied", `The sign-in to ${TOOL_LABEL[this.tool]} wasn't completed.`, "signIn")
    }
    return after
  }
}

function requirePlatform(): Platform {
  const platform = currentPlatform()
  if (!platform) throw unsupported("Unsupported platform")
  return platform
}

function signedOut(tool: Agent): SetupFailure {
  return new SetupFailure("denied", `${TOOL_LABEL[tool]} is signed out.`, "signIn")
}
