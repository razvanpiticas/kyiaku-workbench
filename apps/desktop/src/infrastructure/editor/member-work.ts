import { setTimeout as pause } from "node:timers/promises"

import type { LostReason, TabWork, WaitsFor, WorkReports } from "../../application/editor/agent-tabs-ports.ts"
import type { ProductChange } from "../access/runner-line.ts"
import type { SignedInSite } from "../views/realm-memberships.ts"
import { askAsMember, projectService } from "./member-projects.ts"

/** What isn't heard is told again after these. The product ends a work by itself that it hears nothing of. */
const AGAIN_AFTER_MS = [0, 5000, 60_000]
const [UNAUTHORIZED, MISSING, CONFLICT, SERVER_FAILED] = [401, 404, 409, 500]

interface MemberWorkDependencies {
  readonly site: SignedInSite
  /** The address at which the product's own services have a look. */
  readonly lookService: (lookId: string) => string
  /** The product says that this run has ended. */
  readonly over: (runId: string) => void
  readonly failed: (error: unknown) => void
}

interface Telling {
  /** Aborted when something newer is to be told of the same work. */
  readonly overtaken: AbortController
  readonly ended: Promise<void>
}

/** Tells the product, as the member who is signed in to its site, what became of the agents in the tabs. Of one work it tells one thing after the other. */
export class MemberWork implements WorkReports {
  readonly #deps: MemberWorkDependencies
  readonly #telling = new Map<string, Telling>()

  constructor(deps: MemberWorkDependencies) {
    this.#deps = deps
  }

  standing(work: TabWork, program: string, waitsFor: WaitsFor | null): void {
    this.#tell(work, "standing", { method: "PUT", body: { program, waitsFor } })
  }

  lost(work: TabWork, reason: LostReason, says: string | null, worksAgainAt: Date | null): void {
    this.#tell(work, "lost", { method: "POST", body: { reason, says, worksAgainAtUtc: worksAgainAt?.toISOString() ?? null } })
  }

  /** Nothing is told any more. */
  stop(): void {
    for (const { overtaken } of this.#telling.values()) overtaken.abort()
  }

  #tell(work: TabWork, what: "standing" | "lost", change: ProductChange): void {
    const { runId } = work
    const before = this.#telling.get(runId)
    before?.overtaken.abort()
    const overtaken = new AbortController()
    const ended = (before?.ended ?? Promise.resolve())
      .then(() => this.#untilHeard(work, what, change, overtaken.signal))
      .catch((error: unknown) => { if (!overtaken.signal.aborted) this.#deps.failed(error) })
      .finally(() => { if (this.#telling.get(runId)?.overtaken === overtaken) this.#telling.delete(runId) })
    this.#telling.set(runId, { overtaken, ended })
  }

  async #untilHeard(work: TabWork, what: "standing" | "lost", change: ProductChange, signal: AbortSignal): Promise<void> {
    const { site, lookService, over } = this.#deps
    const { runId } = work
    const address = `${"projectId" in work ? projectService(site.product, work.projectId) : lookService(work.lookId)}/work/${runId}/${what}`
    let fault: unknown
    for (const afterMs of AGAIN_AFTER_MS) {
      await pause(afterMs, undefined, { signal })
      const answer = await askAsMember(site, address, signal, change).catch((error: unknown) => { fault = error })
      signal.throwIfAborted()
      if (!answer || answer.status === UNAUTHORIZED || answer.status >= SERVER_FAILED) continue
      if (answer.status === CONFLICT || answer.status === MISSING) over(runId)
      // Without a plan nothing is written, and the product ends the work by itself.
      else if (!answer.ok) throw new Error(`${site.product.id} answered ${answer.status} about an agent's work`)
      return
    }
    throw new Error(`${site.product.id} didn't hear about an agent's work`, { cause: fault })
  }
}
