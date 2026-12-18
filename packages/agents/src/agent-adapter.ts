import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { ROW_STATUS, SETUP_ACTION, type Agent, type Plan, type Result, type Row, type SetupAction, type SetupRequest } from "@workbench/contracts"

import { settle, SetupFailure, unsupported } from "./failure.ts"
import { currentPlatform, type AgentHost, type Platform } from "./host.ts"

export interface PreparedInstall {
  readonly plan: Omit<Plan, "id">
  /** Every digest the plan rests on, so a changed installer is noticed even when the version is the same. */
  readonly evidence: readonly string[]
  execute(signal: AbortSignal, onProgress: (fraction: number) => void): Promise<void>
}

/** What a check reads from the computer. */
export type AgentState = Omit<Row, "prerequisites">

/** What differs between agents. */
export interface AgentProvider {
  readonly tool: Agent
  /** What the agent needs on this system, installed or not. */
  prerequisites(platform: Platform): string[]
  probe(host: AgentHost, signal: AbortSignal): Promise<AgentState>
  /** Resolves and verifies the publisher's metadata. Changes nothing on the computer. */
  prepare(host: AgentHost, platform: Platform, signal: AbortSignal, version?: string): Promise<PreparedInstall>
  signIn?(host: AgentHost, signal: AbortSignal): Promise<void>
}

export class AgentAdapter {
  readonly tool: Agent
  readonly supported: readonly SetupAction[]
  readonly #provider: AgentProvider
  readonly #host: AgentHost
  #reviewed: { plan: Plan, evidence: readonly string[] } | undefined

  constructor(provider: AgentProvider, host: AgentHost) {
    this.tool = provider.tool
    this.#provider = provider
    this.#host = host
    this.supported = [
      SETUP_ACTION.probe, SETUP_ACTION.preview, SETUP_ACTION.install, SETUP_ACTION.cancel,
      ...(provider.signIn ? [SETUP_ACTION.signIn] : []),
    ]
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
          return this.#signIn(signal)
        default:
          throw new Error(`${this.tool} was asked to ${request.action}`)
      }
    })
  }

  async #probe(signal: AbortSignal): Promise<Row> {
    const platform = currentPlatform()
    const state = await this.#provider.probe(this.#host, signal)
    return { ...state, prerequisites: platform ? this.#provider.prerequisites(platform) : [] }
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

  async #signIn(signal: AbortSignal): Promise<Row> {
    if (!this.#provider.signIn) throw new Error(`${this.tool} has no sign-in here`)
    await this.#provider.signIn(this.#host, signal)
    return this.#probe(signal)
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
