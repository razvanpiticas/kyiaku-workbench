import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { ROW_STATUS, type Plan, type Row } from "@workbench/contracts"
import { SetupFailure } from "@workbench/programs"

export interface PreparedInstall {
  readonly plan: Omit<Plan, "id">
  /** Every digest the plan rests on, so a changed installer is noticed even when the version is the same. */
  readonly evidence: readonly string[]
  execute(signal: AbortSignal, onProgress: (fraction: number) => void): Promise<void>
}

interface InstallSource {
  probe(signal: AbortSignal): Promise<Row>
  /** Resolves and verifies the publisher's metadata. Changes nothing on the computer. */
  prepare(signal: AbortSignal, version?: string): Promise<PreparedInstall>
}

/** Installs only what the member reviewed, and only while it is missing and unchanged. */
export class ReviewedInstall {
  readonly #source: InstallSource
  #reviewed: { plan: Plan, evidence: readonly string[] } | undefined

  constructor(source: InstallSource) {
    this.#source = source
  }

  async preview(signal: AbortSignal): Promise<Row> {
    const row = await this.#source.probe(signal)
    if (row.status !== ROW_STATUS.missing) return row
    const { plan, evidence } = await this.#source.prepare(signal)
    this.#reviewed = { plan: { id: randomUUID(), ...plan }, evidence }
    return { ...row, plan: this.#reviewed.plan }
  }

  async install(planId: string | undefined, signal: AbortSignal, report: (row: Row) => void): Promise<Row> {
    const reviewed = this.#reviewed
    if (!reviewed || reviewed.plan.id !== planId) throw stale("Review the installation again.")
    const before = await this.#source.probe(signal)
    if (before.status !== ROW_STATUS.missing) return before

    const { id: _, ...plan } = reviewed.plan
    const current = await this.#source.prepare(signal, plan.version)
    if (!isDeepStrictEqual(current.plan, plan) || !isDeepStrictEqual(current.evidence, reviewed.evidence)) {
      this.#reviewed = undefined
      throw stale("The publisher changed this installer. Review it again.")
    }
    const working: Row = { ...before, status: ROW_STATUS.working }
    let shown = -1
    await current.execute(signal, fraction => {
      const percent = Math.floor(fraction * 100)
      if (percent === shown) return
      shown = percent
      report({ ...working, progress: percent / 100 })
    })
    const after = await this.#source.probe(signal)
    if (after.version !== plan.version) {
      throw new SetupFailure("uncertain", `The installer finished, but version ${plan.version} wasn't found.`, "retry")
    }
    this.#reviewed = undefined
    return after
  }
}

function stale(reason: string): SetupFailure {
  return new SetupFailure("stale", reason, "review")
}
