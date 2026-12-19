import { z } from "zod"

import type { DeletableRecord, Deletion, DeletionTarget } from "./deletion.ts"
import type { AgentProduct } from "./proxy.ts"
import { isForbidden, ToolRefusal, withTools, type OpenTools, type ToolOptions } from "./tools.ts"

/** How an approved delete ended. Whatever else happened comes as an error. */
export type Commit =
  | { readonly outcome: "deleted" }
  /** The record, or the right to delete it, isn't what the member approved. Nothing was sent. */
  | { readonly outcome: "changed" }
  /** The product understood the request and said no, in its own words. */
  | { readonly outcome: "refused", readonly reason: string }

export interface CommitOptions extends ToolOptions {
  /** Different for every approval. */
  readonly name: string
  /** Keeps the key before the delete leaves, because from then on only an answer says what happened. Nothing is sent unless it resolves. */
  readonly sending: (key: string) => Promise<void>
  /** The delete is decided, and closing its key failed. */
  readonly unclosed: (error: unknown) => void
}

/** Codes that come before anything is changed. After any other one nobody knows. */
const SAYS_NO = new Set(["INVALID_ARGUMENT", "NOT_FOUND", "CONFLICT"])
const refusalSchema = z.object({ message: z.string().min(1), fields: z.array(z.object({ name: z.string() })).default([]) })

/** Reads the record as it is now. Unavailable means that this account may not delete, or no longer sees the product. */
export function reviewDeletion(product: AgentProduct, target: DeletionTarget, options: ToolOptions): Promise<DeletableRecord | "missing" | "unavailable" | "denied"> {
  const deletion = deletionOf(product)
  return withTools(product.agentAccess.endpoint, options, async tools => {
    if (!await mayDelete(tools, deletion)) return "unavailable"
    return await deletion.read(tools.call, target) ?? "missing"
  })
}

/** Checks the record once more, and deletes it only if it is still the one that was approved. */
export async function commitDeletion(
  product: AgentProduct, target: DeletionTarget, approved: DeletableRecord, { name, sending, unclosed, ...options }: CommitOptions,
): Promise<Commit> {
  const deletion = deletionOf(product)
  const commit = await withTools(product.agentAccess.endpoint, options, async (tools): Promise<Commit> => {
    const { call } = tools
    const isSame = async () => {
      const now = await deletion.read(call, target)
      return now?.revision === approved.revision && now.title === approved.title
    }
    if (!await mayDelete(tools, deletion) || !await isSame()) return { outcome: "changed" }
    const key = await deletion.begin(call, target, name)
    let sent = false
    const remove = async (): Promise<Commit> => {
      // Opening the key took a moment, and Fuseki compares no revision by itself.
      if (!await isSame()) return { outcome: "changed" }
      await sending(key)
      sent = true
      try {
        await deletion.remove(call, target, approved, key)
        return { outcome: "deleted" }
      } catch (error) {
        const refused = refusalIn(error, deletion)
        if (refused) return refused
        throw error
      }
    }
    const close = () => deletion.conclude(call, target, key).catch(unclosed)
    try {
      const outcome = await remove()
      await close()
      return outcome
    } catch (error) {
      // Whoever finds out about a delete that was sent closes the key then.
      if (!sent) await close()
      throw error
    }
  })
  return commit === "denied" ? { outcome: "changed" } : commit
}

/** Finds out what became of a delete without an answer. It never sends the delete again. */
export function concludeDeletion(product: AgentProduct, target: DeletionTarget, key: string, options: ToolOptions): Promise<boolean | "denied"> {
  return withTools(product.agentAccess.endpoint, options, ({ call }) => deletionOf(product).conclude(call, target, key))
}

async function mayDelete({ list }: OpenTools, { tool }: Deletion): Promise<boolean> {
  return (await list()).some(({ name }) => name === tool)
}

function deletionOf({ agentActions: { deletion } }: AgentProduct): Deletion {
  if (!deletion) throw new Error("This product has no delete for agents")
  return deletion
}

/** What a refused delete means. Nothing comes back for an error that says nothing about the record. */
function refusalIn(error: unknown, { versionField }: Deletion): Commit | undefined {
  if (isForbidden(error)) return { outcome: "changed" }
  if (!(error instanceof ToolRefusal) || !SAYS_NO.has(error.code)) return undefined
  const { message, fields } = refusalSchema.parse(error.answer)
  const stale = error.code === "NOT_FOUND" || fields.some(({ name }) => name === versionField)
  return stale ? { outcome: "changed" } : { outcome: "refused", reason: message }
}
