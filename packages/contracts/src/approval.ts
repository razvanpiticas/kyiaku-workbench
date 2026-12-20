import { z } from "zod"

/** How long a request waits for the member. After that the record may be another one than the member saw. */
export const APPROVAL_TIME_MS = 10 * 60_000

/** One request of an agent to delete one record, as the trusted console shows it. */
export const approvalSchema = z.strictObject({
  id: z.uuid(),
  /**
   * Waiting is the only state with a question. Verifying runs from the member's approval until the product answered, and
   * reconciling until it said what became of an answer that got lost. The others are ends. Unconfirmed means that the
   * product didn't say, so nobody knows yet.
   */
  state: z.enum(["waiting", "verifying", "reconciling", "deleted", "cancelled", "stale", "failed", "unconfirmed"]),
  product: z.string().min(1),
  project: z.string().min(1),
  account: z.string().min(1),
  title: z.string(),
  /** The short name people use for the record. */
  code: z.string().min(1),
  /** The revision, for a product that counts them. */
  revision: z.int().optional(),
  /** What else goes with the record, and whether it can come back. */
  consequence: z.string().min(1),
  changedAtUtc: z.iso.datetime({ offset: true }),
  /** Why it failed, or why a product that was reached didn't say what happened. */
  reason: z.string().min(1).optional(),
})
export type Approval = z.infer<typeof approvalSchema>

export const decisionSchema = z.strictObject({
  id: z.uuid(),
  /** Reconcile asks the product again about a lost answer. Close puts an end away. */
  choice: z.enum(["approve", "decline", "reconcile", "close"]),
})
export type Decision = z.infer<typeof decisionSchema>
