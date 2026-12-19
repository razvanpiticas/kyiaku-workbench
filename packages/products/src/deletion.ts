import type { z } from "zod"

import type { SiteRequest } from "./agent-actions.ts"
import type { ProductDescriptor } from "./descriptor.ts"
import type { CallTool } from "./tools.ts"

/** The one record a delete is about, as its product addresses it. */
export interface DeletionTarget {
  readonly project: string
  readonly record: string
  /** The revision the agent read, if its request names one. */
  readonly read?: string
}

/** A record as its product showed it at one moment. */
export interface DeletableRecord {
  readonly title: string
  /** The short name people use for it, such as KWB-5. */
  readonly code: string
  /** Changes with every change of the record. It is only ever compared. */
  readonly revision: string
  /** The same revision as a number somebody can read, for a product that counts them. */
  readonly counted?: number
  readonly changedAtUtc: string
}

/**
 * The only delete an agent can ask a product for. It runs under a key that is new for every approval, because neither
 * product takes an idempotency key from its callers. The key tells afterwards what happened.
 */
export interface Deletion {
  readonly tool: string
  /** What the agent reads about the tool. */
  readonly description: string
  /** What the member has to know before approving, beside the record itself. */
  readonly consequence: string
  /** The tool's own request. Whatever else an agent sends is refused. */
  readonly request: z.ZodType<DeletionTarget>
  /** What the site sends when somebody deletes by hand, with * for each id. */
  readonly siteRequest: string
  /** Names the revision in a refusal, for a product that compares it. */
  readonly versionField?: string
  /** Reads the target from those ids, in their order. */
  targetOf(ids: readonly string[]): DeletionTarget | undefined
  /** Nothing comes back when the record is gone, or this account doesn't see it. */
  read(call: CallTool, target: DeletionTarget): Promise<DeletableRecord | undefined>
  /** Opens the key. `name` is different for every approval. */
  begin(call: CallTool, target: DeletionTarget, name: string): Promise<string>
  /** Rejects unless the product confirmed the delete. */
  remove(call: CallTool, target: DeletionTarget, record: DeletableRecord, key: string): Promise<void>
  /** Closes the key, so nothing can arrive under it any more, and then says whether the record went with it. */
  conclude(call: CallTool, target: DeletionTarget, key: string): Promise<boolean>
}

/** The record that a request of the site would delete, if a member may approve that for an agent. */
export function deletionIn({ agentActions: { deletion } }: Pick<ProductDescriptor, "agentActions">, { method, url }: SiteRequest): DeletionTarget | undefined {
  const address = new URL(url)
  if (!deletion || address.protocol !== "https:") return undefined
  const ids = idsIn(`${method} ${address.host}${address.pathname}`, deletion.siteRequest)
  return ids && deletion.targetOf(ids)
}

const NAME_OR_ID = /^[\w-]+$/

/** The ids in a request, in place of each * of its pattern. Nothing comes back for another request. */
export function idsIn(sent: string, pattern: string): string[] | undefined {
  const parts = sent.split("/")
  const expected = pattern.split("/")
  if (parts.length !== expected.length) return undefined
  const ids: string[] = []
  for (const [index, part] of expected.entries()) {
    const found = parts[index] ?? ""
    if (part !== "*" ? part !== found : !NAME_OR_ID.test(found)) return undefined
    if (part === "*") ids.push(found)
  }
  return ids
}
