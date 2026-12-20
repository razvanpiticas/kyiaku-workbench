import { TOOL_LABEL, type Failure, type Profile, type Result, type Routine } from "@workbench/contracts"
import { nextTime, readRoutines, type AgentAccess, type Fetch, type ProductRoutine } from "@workbench/products"

import type { RoutineSource } from "../../application/presence.ts"
import { VaultClosed } from "./grant-store.ts"
import { accessDenied, Link } from "./link.ts"
import type { LiveGrants } from "./live-grants.ts"

interface RoutinesDependencies {
  /** The agent whose access is used. */
  readonly profile: () => Profile
  readonly grants: LiveGrants
  readonly fetch: Fetch
  readonly version: string
  readonly now: () => Date
  readonly failed: (product: string, error: unknown) => void
}

interface RoutineProduct {
  readonly id: string
  readonly label: string
  readonly agentAccess: AgentAccess
}

const READ_TIMEOUT_MS = 15_000

/** One product's routines, read with the selected agent's own access. Nothing is changed there. */
export class ProductRoutines implements RoutineSource {
  readonly #product: RoutineProduct
  readonly #deps: RoutinesDependencies

  constructor(product: RoutineProduct, deps: RoutinesDependencies) {
    this.#product = product
    this.#deps = deps
  }

  async read(signal: AbortSignal): Promise<Result<readonly Routine[]>> {
    const { id, label, agentAccess } = this.#product
    const { grants, version, failed } = this.#deps
    const link = new Link(this.#deps.fetch, signal)
    link.limit(READ_TIMEOUT_MS)
    const profile = this.#deps.profile()
    try {
      const live = await grants.renew({ profile, product: id }, agentAccess, link)
      if (!live) return refusal({ code: "invalid", reason: `Connect ${TOOL_LABEL[profile.agent]} to ${label} in Settings to see its routines.`, recovery: "connect" })
      const routines = await readRoutines(agentAccess, { accessToken: live.accessToken, version, fetch: link.fetch, signal: link.signal })
      return routines === "denied" ? refusal(accessDenied(label, live.grant.account)) : { ok: true, value: routines.map(routine => this.#row(routine)) }
    } catch (error) {
      if (error instanceof VaultClosed) return refusal(error.failure)
      const expected = link.failure(label)
      // Two products share one list here, so a timeout names its own.
      if (expected) return refusal(expected.code === "timeout" ? { ...expected, reason: `${label} didn't answer in time.` } : expected)
      if (!signal.aborted) failed(id, error)
      return refusal({ code: "uncertain", reason: `The routines of ${label} couldn't be read.`, recovery: "retry" })
    }
  }

  #row({ id, project, name, schedule, timeZone, isEnabled }: ProductRoutine): Routine {
    const next = isEnabled ? this.#next(schedule, timeZone) : undefined
    return {
      id: `${this.#product.id}/${id}`,
      label: `${this.#product.label} · ${project} · ${name}`,
      // The product's switch is for everyone. Workbench has no way yet to choose this computer for a routine.
      selected: false,
      ...(next && { nextUtc: next.toISOString() }),
    }
  }

  /** A schedule that can't be read leaves out the time and nothing else. */
  #next(schedule: string, timeZone: string): Date | undefined {
    try {
      return nextTime(schedule, timeZone, this.#deps.now())
    } catch (error) {
      this.#deps.failed(this.#product.id, error)
      return undefined
    }
  }
}

function refusal(error: Failure): { ok: false, error: Failure } {
  return { ok: false, error }
}
