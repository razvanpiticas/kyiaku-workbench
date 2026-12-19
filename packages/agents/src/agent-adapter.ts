import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import {
  ROW_STATUS, SETUP_ACTION, TOOL_LABEL,
  type Agent, type Plan, type Result, type Row, type SetupAction, type SessionLink, type SetupRequest, type SignInMethod,
} from "@workbench/contracts"

import { settle, SetupFailure, unsupported } from "./failure.ts"
import { findAgent } from "./find-agent.ts"
import { currentPlatform, type AgentHost, type Platform } from "./host.ts"
import type { AgentCommand, Command } from "./process.ts"

export interface PreparedInstall {
  readonly plan: Omit<Plan, "id">
  /** Every digest the plan rests on, so a changed installer is noticed even when the version is the same. */
  readonly evidence: readonly string[]
  execute(signal: AbortSignal, onProgress: (fraction: number) => void): Promise<void>
}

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
  probe(host: AgentHost, signal: AbortSignal): Promise<AgentState>
  /** Resolves and verifies the publisher's metadata. Changes nothing on the computer. */
  prepare(host: AgentHost, platform: Platform, signal: AbortSignal, version?: string): Promise<PreparedInstall>
  /** Empty when the provider's own page offers every choice. */
  readonly signInMethods: readonly SignInOption[]
  signIn(request: SignInRequest): Promise<void>
  /** The interactive session: the link to its own tools, and no other connection to the products. The profile stays as it is. */
  launch(request: LaunchRequest): Promise<Command>
}

export class AgentAdapter {
  readonly tool: Agent
  readonly supported: readonly SetupAction[] = [
    SETUP_ACTION.probe, SETUP_ACTION.preview, SETUP_ACTION.install, SETUP_ACTION.cancel, SETUP_ACTION.signIn,
  ]
  readonly #provider: AgentProvider
  readonly #host: AgentHost
  #reviewed: { plan: Plan, evidence: readonly string[] } | undefined

  constructor(provider: AgentProvider, host: AgentHost) {
    this.tool = provider.tool
    this.#provider = provider
    this.#host = host
  }

  run(request: SetupRequest, signal: AbortSignal, report: (row: Row) => void): Promise<Result<Row>> {
    return settle(() => {
      switch (request.action) {
        case SETUP_ACTION.probe:
          return this.#probe(signal)
        case SETUP_ACTION.preview:
          return this.#preview(signal)
        case SETUP_ACTION.install:
          return this.#install(request.planId, signal, report)
        case SETUP_ACTION.signIn:
          return this.#signIn(request, signal, report)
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
      const command = await findAgent(this.tool, this.#host, signal)
      if (status === ROW_STATUS.missing || !command) {
        throw new SetupFailure("unsupported", `${TOOL_LABEL[this.tool]} isn't installed any more.`, "review")
      }
      if (status !== ROW_STATUS.ready) {
        throw new SetupFailure("denied", `${TOOL_LABEL[this.tool]} is signed out.`, "signIn")
      }
      return this.#provider.launch({ host: this.#host, command, link, signal })
    })
  }

  async #probe(signal: AbortSignal): Promise<Row> {
    const platform = currentPlatform()
    const state = await this.#provider.probe(this.#host, signal)
    const methods = this.#provider.signInMethods.map(({ id, label }) => ({ id, label }))
    return {
      ...state,
      prerequisites: platform ? this.#provider.prerequisites(platform) : [],
      ...(state.status === ROW_STATUS.installed && methods.length > 1 && { signInMethods: methods }),
    }
  }

  async #preview(signal: AbortSignal): Promise<Row> {
    const row = await this.#probe(signal)
    if (row.status !== ROW_STATUS.missing) return row
    const { plan, evidence } = await this.#provider.prepare(this.#host, requirePlatform(), signal)
    this.#reviewed = { plan: { id: randomUUID(), ...plan }, evidence }
    return { ...row, plan: this.#reviewed.plan }
  }

  async #install(planId: string | undefined, signal: AbortSignal, report: (row: Row) => void): Promise<Row> {
    const reviewed = this.#reviewed
    if (!reviewed || reviewed.plan.id !== planId) throw stale("Review the installation again.")
    const before = await this.#probe(signal)
    if (before.status !== ROW_STATUS.missing) return before

    const { id: _, ...plan } = reviewed.plan
    const current = await this.#provider.prepare(this.#host, requirePlatform(), signal, plan.version)
    if (!isDeepStrictEqual(current.plan, plan) || !isDeepStrictEqual(current.evidence, reviewed.evidence)) {
      this.#reviewed = undefined
      throw stale("The publisher changed this installer. Review it again.")
    }
    const working: Row = { tool: this.tool, status: ROW_STATUS.working, prerequisites: before.prerequisites }
    let shown = -1
    await current.execute(signal, fraction => {
      const percent = Math.floor(fraction * 100)
      if (percent === shown) return
      shown = percent
      report({ ...working, progress: percent / 100 })
    })
    const after = await this.#probe(signal)
    if (after.version !== plan.version) {
      throw new SetupFailure("uncertain", `The installer finished, but version ${plan.version} wasn't found.`, "retry")
    }
    this.#reviewed = undefined
    return after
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
      runInTerminal: async command => {
        report({ ...row, status: ROW_STATUS.working, terminal: operationId })
        await this.#host.terminal(operationId, command, signal)
        report({ ...row, status: ROW_STATUS.working })
      },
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

function stale(reason: string): SetupFailure {
  return new SetupFailure("stale", reason, "review")
}
