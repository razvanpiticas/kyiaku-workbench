import type { Result } from "@workbench/contracts"

import type { Approval, Asked, Decided, DeletionRequest, DeletionSource, Target } from "./approval.ts"
import type { SourceAnswer } from "./compare.ts"

/** The page that an agent used to ask for a delete. */
export interface DeletingSite {
  /** True when this account is the one signed in there. */
  isSignedIn(account: string): Promise<boolean>
  /** Loads the page again, which doesn't hear about changes from outside. */
  refresh(): void
}

/** The deletes of one session's agent. Each one waits for the member, whichever way the agent asked for it. */
export class AgentDeletes {
  readonly #approval: Pick<Approval, "ask">
  readonly #ended = new AbortController()

  constructor(approval: Pick<Approval, "ask">) {
    this.#approval = approval
  }

  /** Answers a call of the product's delete tool once the member decided. Giving up the call takes the question back. */
  async fromTool(source: DeletionSource, target: Target, signal: AbortSignal): Promise<Result<SourceAnswer>> {
    const asked = await this.#ask({ source, target, signal })
    if (!asked.ok) return asked
    const { title, decided } = asked.value
    const { state, reason } = await decided
    return {
      ok: true,
      value: {
        refused: state !== "deleted",
        answer: { record: target.record, title, state, message: `${MESSAGE[state]}${reason === undefined ? "" : ` ${reason}`}` },
      },
    }
  }

  /** Says what became of a delete that the site wanted to send. It was stopped, and only an approval deletes the record. */
  async fromSite(source: DeletionSource, target: Target, site: DeletingSite): Promise<string> {
    const asked = await this.#ask({
      source, target, signal: this.#ended.signal, mayUse: account => site.isSignedIn(account), deleted: () => site.refresh(),
    })
    if (!asked.ok) return `Workbench stopped the site's request to delete ${target.record}. ${asked.error.reason} The member wasn't asked, and nothing was deleted.`
    return `Workbench stopped the site's request to delete ${target.record} and asked the member about “${asked.value.title}” in its console. Nothing is deleted yet. Read the page again after the member decided.`
  }

  /** The session is over, and nothing it asked for can be approved any more. */
  close(): void {
    this.#ended.abort()
  }

  #ask(request: DeletionRequest): Promise<Result<Asked>> {
    return this.#approval.ask({ ...request, signal: AbortSignal.any([request.signal, this.#ended.signal]) })
  }
}

const MESSAGE: Readonly<Record<Decided["state"], string>> = {
  deleted: "The member approved it, and the product confirmed the delete.",
  cancelled: "Nothing was deleted, because the member didn't approve it. Don't ask again unless the member wants it.",
  stale: "Nothing was deleted. The record, the account or its rights changed, or the request expired. Read the record again before you ask again.",
  failed: "Nothing was deleted.",
  unconfirmed: "The product didn't confirm the delete. Read the record before you do anything else with it.",
}
