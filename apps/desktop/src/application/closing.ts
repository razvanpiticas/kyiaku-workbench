import type { HostEvent, OpenDecision } from "@workbench/contracts"

import type { Approval } from "./approval.ts"
import { openDecision } from "./open-decision.ts"

interface ClosingDependencies {
  readonly approval: Pick<Approval, "current">
  readonly now: () => number
  readonly publish: (event: Extract<HostEvent, { type: "closing" }>) => void
}

/** The second half of a double click on the window's button isn't an answer to what nobody could read yet. */
export const READ_MS = 700

/** Lets the window close, but only once the member read what that does to an open decision about a delete. */
export class Closing {
  readonly #deps: ClosingDependencies
  #told: OpenDecision | undefined
  #toldAt = 0

  constructor(deps: ClosingDependencies) {
    this.#deps = deps
  }

  get state(): Extract<HostEvent, { type: "closing" }> {
    return { type: "closing", ...(this.#told && { decision: this.#told }) }
  }

  /** True when the window may close now. Otherwise it says why not, and the same wish again closes it. */
  request(): boolean {
    const decision = openDecision(this.#deps.approval)
    if (!decision) return true
    if (isSame(this.#told, decision)) return this.#deps.now() - this.#toldAt >= READ_MS
    this.#tell(decision)
    return false
  }

  /** The member keeps the window open. */
  stay(): void {
    this.#tell(undefined)
  }

  /** The decision went on while the member reads about it. Nothing is left to say once it is over. */
  follow(): void {
    if (!this.#told) return
    const decision = openDecision(this.#deps.approval)
    if (!isSame(this.#told, decision)) this.#tell(decision)
  }

  #tell(decision: OpenDecision | undefined): void {
    this.#told = decision
    this.#toldAt = this.#deps.now()
    this.#deps.publish(this.state)
  }
}

function isSame(one: OpenDecision | undefined, other: OpenDecision | undefined): boolean {
  return one?.id === other?.id && one?.kind === other?.kind
}
