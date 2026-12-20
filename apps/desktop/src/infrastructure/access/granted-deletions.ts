import { TOOL_LABEL, type Failure, type Profile, type Result } from "@workbench/contracts"
import { accountOf, commitDeletion, concludeDeletion, reviewDeletion, type AgentProduct } from "@workbench/products"

import type { Committed, Concluded, DeletionSource, Review, Target } from "../../application/approval.ts"
import type { GrantedSource } from "./granted-source.ts"
import type { SentDeletes } from "./sent-deletes.ts"

interface GrantedDeletionsDependencies {
  readonly product: AgentProduct & { readonly id: string }
  readonly source: Pick<GrantedSource, "label" | "use" | "projectName">
  /** The agent whose access is used. */
  readonly profile: Profile
  readonly sent: Pick<SentDeletes, "add" | "remove">
  readonly now: () => Date
  /** A delete is decided, and its run or change set couldn't be closed. */
  readonly unclosed: (error: unknown) => void
}

/** Deletes in one product with the access the member gave this agent. Nothing here decides whether it may. */
export class GrantedDeletions implements DeletionSource {
  readonly label: string
  readonly consequence: string
  readonly #deps: GrantedDeletionsDependencies

  constructor(deps: GrantedDeletionsDependencies) {
    const { deletion } = deps.product.agentActions
    if (!deletion) throw new Error(`${deps.source.label} has no delete for agents`)
    this.label = deps.source.label
    this.consequence = deletion.consequence
    this.#deps = deps
  }

  async review(target: Target, signal: AbortSignal): Promise<Result<Review>> {
    const { product, source } = this.#deps
    const found = await source.use(signal, async options => {
      const record = await reviewDeletion(product, target, options)
      return record === "denied" ? record : { record, account: accountOf(options.accessToken) }
    })
    if (!found.ok) return found
    const { record, account } = found.value
    if (record === "unavailable") return refusal("denied", `This agent's account may not delete in ${this.label}.`, "review")
    if (record === "missing") return refusal("invalid", `${this.label} shows this account no such record.`, "review")
    if (target.read !== undefined && target.read !== record.revision) {
      return refusal("stale", `The record changed since it was read. ${this.label} is at version ${record.revision} now. Read it again.`, "review")
    }
    return { ok: true, value: { target, record, account, project: await source.projectName(target.project, signal) ?? target.project } }
  }

  async commit({ target, record, account }: Review, id: string): Promise<Committed> {
    const { product, source, profile, sent, now, unclosed } = this.#deps
    let key: string | undefined
    let unkept = false
    const sending = async (opened: string) => {
      try {
        await sent.add({
          product: product.id, profile, account: account.id, project: target.project, record: target.record, code: record.code,
          key: opened, sentAtUtc: now().toISOString(),
        })
      } catch (error) {
        unkept = true
        throw error
      }
      key = opened
    }
    const result = await source.use(new AbortController().signal, async options => {
      // The token that is checked here is the one that deletes.
      if (accountOf(options.accessToken).id !== account.id) return { outcome: "changed" as const }
      return commitDeletion(product, target, record, { ...options, name: id, sending, unclosed })
    })
    if (result.ok) {
      if (key !== undefined) await sent.remove(key)
      return result.value.outcome === "refused" ? { outcome: "failed", reason: result.value.reason } : result.value
    }
    if (key !== undefined) return { outcome: "uncertain", key }
    if (unkept) return { outcome: "failed", reason: "Workbench couldn’t keep a note of the request on this computer, so it wasn’t sent." }
    return result.error.recovery === "connect" ? { outcome: "changed" } : { outcome: "failed", reason: result.error.reason }
  }

  async conclude({ target, account }: Review, key: string): Promise<Concluded> {
    const { product, source, profile, sent } = this.#deps
    const result = await source.use(new AbortController().signal, async options =>
      // Another account may not see the run or change set, and its answer would say nothing.
      accountOf(options.accessToken).id === account.id ? concludeDeletion(product, target, key, options) : "elsewhere")
    const agent = TOOL_LABEL[profile.agent]
    if (!result.ok) {
      switch (result.error.code) {
        case "denied":
        case "invalid":
          return { outcome: "hidden", reason: `${agent} has no access to ${this.label} any more. Connect it in Settings, then check again.` }
        case "unsupported":
          return { outcome: "hidden", reason: result.error.reason }
        default:
          throw new Error(`${this.label} didn't say what became of the delete: ${result.error.code}`)
      }
    }
    if (result.value === "elsewhere") return { outcome: "hidden", reason: `${agent}’s access to ${this.label} now belongs to another account, which can’t see what happened.` }
    await sent.remove(key)
    return { outcome: result.value ? "deleted" : "kept" }
  }
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
