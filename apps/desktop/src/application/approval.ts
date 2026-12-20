import { APPROVAL_TIME_MS, type Approval as ApprovalView, type Decision, type Failure, type Result } from "@workbench/contracts"

import { isOpen, nextState } from "../domain/approval.ts"

/** The one record a request is about, as its product addresses it. */
export interface Target {
  readonly project: string
  readonly record: string
  /** The revision the agent read, if it named one. */
  readonly read?: string
}

/** The record as the product showed it to one account. Approving it approves nothing else. */
export interface Review {
  readonly target: Target
  readonly record: {
    readonly title: string
    readonly code: string
    readonly revision: string
    readonly counted?: number
    readonly changedAtUtc: string
  }
  readonly project: string
  readonly account: { readonly id: string, readonly name: string }
}

export type Committed =
  | { readonly outcome: "deleted" }
  /** The record, the account or its rights changed since the member saw them. Nothing was deleted. */
  | { readonly outcome: "changed" }
  /** Nothing was deleted, for this reason. */
  | { readonly outcome: "failed", readonly reason: string }
  /** The delete left and no answer came. The key finds out what happened. */
  | { readonly outcome: "uncertain", readonly key: string }

/** What became of a delete whose answer got lost. */
export type Concluded =
  | { readonly outcome: "deleted" }
  /** It never will be deleted under this key. */
  | { readonly outcome: "kept" }
  /** The product can be reached, and doesn't tell this agent, for this reason. */
  | { readonly outcome: "hidden", readonly reason: string }

/** Deletes in one product, with the access of the session's own agent. */
export interface DeletionSource {
  readonly label: string
  /** What the member has to know before approving, beside the record itself. */
  readonly consequence: string
  /** Reads the record, and whether this account may delete it. */
  review(target: Target, signal: AbortSignal): Promise<Result<Review>>
  /** Checks everything again and deletes once. `id` is the approval's own. */
  commit(review: Review, id: string): Promise<Committed>
  /** Asks what happened under this key. Rejects without an answer. */
  conclude(review: Review, key: string): Promise<Concluded>
}

export interface DeletionRequest {
  readonly source: DeletionSource
  readonly target: Target
  /** Ends when nobody waits for the decision any more, at the latest with the session. */
  readonly signal: AbortSignal
  /** Another condition on the account, checked with the request and again before the delete. */
  readonly mayUse?: (account: string) => Promise<boolean>
  /** Runs once after the record was deleted. */
  readonly deleted?: () => void
}

/** A delete that left before Workbench closed, without an answer. */
export interface Unanswered {
  readonly source: DeletionSource
  readonly review: Review
  readonly key: string
}

/** How a request ended. */
export interface Decided {
  readonly state: "deleted" | "cancelled" | "stale" | "failed" | "unconfirmed"
  readonly reason?: string
}

export interface Asked {
  readonly title: string
  readonly decided: Promise<Decided>
}

interface ApprovalDependencies {
  readonly publish: (approval: ApprovalView | undefined) => void
  readonly now: () => number
  readonly log: { failure(error: unknown): void }
}

interface Entry {
  readonly request: DeletionRequest
  readonly review: Review
  readonly expiresAt: number
  readonly answer: (decided: Decided) => void
  readonly stop: () => void
  view: ApprovalView
  /** Set when an answer got lost. */
  key?: string
}

/** Waits between the questions about a lost answer. A product may need a moment until it answers again. */
const RECONCILE_AFTER_MS = [0, 2000, 5000]
/** Closing Workbench waits this long for a delete that already left. */
const LEAVE_AFTER_MS = 15_000

/**
 * Holds the one delete that an agent asked for until the member decides in the trusted console. An approval counts for
 * the record, revision and account that were shown, until it expires or its session ends, and it is used up at once.
 */
export class Approval {
  readonly #deps: ApprovalDependencies
  #entry: Entry | undefined
  /** True while a record is read before its question appears. */
  #reading = false
  #working: Promise<void> | undefined
  readonly #leaving = new AbortController()
  /** Each is shown once the one before it was put away. */
  readonly #unanswered: Unanswered[] = []

  constructor(deps: ApprovalDependencies) {
    this.#deps = deps
  }

  get current(): ApprovalView | undefined {
    return this.#entry?.view
  }

  /** Shows the member the question. A refusal means that there is none. */
  async ask(request: DeletionRequest): Promise<Result<Asked>> {
    if (this.#reading || (this.#entry && isOpen(this.#entry.view.state))) {
      return refusal("invalid", "Another delete is waiting in the Workbench console. The member has to finish it first.", "review")
    }
    this.#reading = true
    try {
      const reviewed = await request.source.review(request.target, request.signal)
      if (!reviewed.ok) return reviewed
      if (request.mayUse && !await request.mayUse(reviewed.value.account.id)) {
        return refusal("denied", `The member uses another account on the site of ${request.source.label} than this agent has. The member has to delete it there.`, "review")
      }
      if (request.signal.aborted) return refusal("cancelled", "Cancelled", "retry")
      return { ok: true, value: this.#open(request, reviewed.value) }
    } catch (error) {
      this.#deps.log.failure(error)
      return refusal("uncertain", `${request.source.label} couldn't be asked.`, "retry")
    } finally {
      this.#reading = false
    }
  }

  /** Looks up what became of deletes that left before the last time Workbench closed. None is sent again. */
  resume(unanswered: readonly Unanswered[]): void {
    this.#unanswered.push(...unanswered)
    if (!this.#entry) this.#resumeNext()
  }

  /** Takes the member's choice. One that is about another request, or comes twice, changes nothing. */
  decide({ id, choice }: Decision): void {
    const entry = this.#entry
    if (entry?.view.id !== id) return
    const next = nextState(entry.view.state, choice, this.#deps.now() < entry.expiresAt)
    switch (next) {
      case undefined:
        return
      case "gone":
        this.#entry = undefined
        this.#deps.publish(undefined)
        this.#resumeNext()
        return
      case "verifying":
        this.#change(entry, "verifying")
        this.#work(entry, this.#commit(entry))
        return
      case "reconciling":
        this.#work(entry, this.#reconcile(entry))
        return
      case "waiting":
        throw new Error("No choice asks again")
      default:
        this.#end(entry, next)
    }
  }

  /** Takes an open question back, and lets a delete that already left finish. A lost answer is looked up at the next start. */
  async dispose(): Promise<void> {
    this.#leaving.abort()
    if (this.#entry) this.decide({ id: this.#entry.view.id, choice: "decline" })
    await Promise.race([this.#working, new Promise(resolve => setTimeout(resolve, LEAVE_AFTER_MS))])
  }

  #open(request: DeletionRequest, review: Review): Asked {
    const id = crypto.randomUUID()
    const { promise, resolve } = Promise.withResolvers<Decided>()
    const decline = () => this.decide({ id, choice: "decline" })
    const timer = setTimeout(() => this.#expire(entry), APPROVAL_TIME_MS)
    request.signal.addEventListener("abort", decline, { once: true })
    const entry: Entry = {
      request, review,
      expiresAt: this.#deps.now() + APPROVAL_TIME_MS,
      answer: resolve,
      stop: () => {
        clearTimeout(timer)
        request.signal.removeEventListener("abort", decline)
      },
      view: viewOf(id, "waiting", request.source, review),
    }
    this.#entry = entry
    this.#deps.publish(entry.view)
    return { title: review.record.title, decided: promise }
  }

  #resumeNext(): void {
    const next = this.#unanswered.shift()
    if (!next) return
    const { source, review, key } = next
    const entry: Entry = {
      request: { source, target: review.target, signal: this.#leaving.signal }, review, key,
      expiresAt: 0,
      answer: () => undefined,
      stop: () => undefined,
      view: viewOf(crypto.randomUUID(), "reconciling", source, review),
    }
    this.#entry = entry
    this.#work(entry, this.#reconcile(entry))
  }

  #expire(entry: Entry): void {
    if (entry.view.state === "waiting") this.#end(entry, "stale")
  }

  async #commit(entry: Entry): Promise<void> {
    const { request: { source, mayUse }, review, view: { id } } = entry
    if (mayUse && !await mayUse(review.account.id)) {
      this.#end(entry, "stale")
      return
    }
    const committed = await source.commit(review, id)
    switch (committed.outcome) {
      case "deleted":
        this.#end(entry, "deleted")
        return
      case "changed":
        this.#end(entry, "stale")
        return
      case "failed":
        this.#end(entry, "failed", committed.reason)
        return
      case "uncertain":
        entry.key = committed.key
        await this.#reconcile(entry)
    }
  }

  /** Only asks. The delete is never sent a second time. */
  async #reconcile(entry: Entry): Promise<void> {
    const { request: { source }, review, key } = entry
    const { signal } = this.#leaving
    if (key === undefined) throw new Error("Nothing was sent that could be asked about")
    this.#change(entry, "reconciling")
    for (const delay of RECONCILE_AFTER_MS) {
      await pause(delay, signal)
      // The first question is asked in any case. It may spare the next start.
      if (delay > 0 && signal.aborted) break
      try {
        const concluded = await source.conclude(review, key)
        switch (concluded.outcome) {
          case "deleted":
            this.#end(entry, "deleted")
            return
          case "kept":
            this.#end(entry, "failed", `The request to delete ${review.record.code} never reached ${source.label}.`)
            return
          case "hidden":
            this.#end(entry, "unconfirmed", concluded.reason)
            return
        }
      } catch (error) {
        this.#deps.log.failure(error)
      }
    }
    this.#end(entry, "unconfirmed")
  }

  #work(entry: Entry, work: Promise<void>): void {
    this.#working = work.catch((error: unknown) => {
      this.#deps.log.failure(error)
      this.#end(entry, "failed", "Workbench couldn't finish this. Look at the record before you ask for it again.")
    })
  }

  #change(entry: Entry, state: ApprovalView["state"], reason?: string): void {
    const { reason: _reason, ...view } = entry.view
    entry.view = { ...view, state, ...(reason !== undefined && { reason }) }
    this.#deps.publish(entry.view)
  }

  #end(entry: Entry, state: Decided["state"], reason?: string): void {
    entry.stop()
    this.#change(entry, state, reason)
    entry.answer({ state, ...(reason !== undefined && { reason }) })
    if (state === "deleted") entry.request.deleted?.()
  }
}

function viewOf(id: string, state: ApprovalView["state"], source: DeletionSource, { record, project, account }: Review): ApprovalView {
  return {
    id, state, product: source.label, project, account: account.name, title: record.title, code: record.code,
    ...(record.counted !== undefined && { revision: record.counted }), changedAtUtc: record.changedAtUtc, consequence: source.consequence,
  }
}

/** Ends early, without an error, when the signal does. */
function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const end = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", end)
      resolve()
    }
    const timer = setTimeout(end, signal.aborted ? 0 : milliseconds)
    signal.addEventListener("abort", end, { once: true })
  })
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
