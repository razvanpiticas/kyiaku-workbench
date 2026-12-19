/** Where the request of an agent stands. */
export type ApprovalState = "waiting" | "verifying" | "reconciling" | "deleted" | "cancelled" | "stale" | "failed" | "unconfirmed"
export type Choice = "approve" | "decline" | "reconcile" | "close"

/** What a choice of the member means in each state. Whatever isn't here means nothing, such as a second click. */
const NEXT: Readonly<Record<Choice, Readonly<Partial<Record<ApprovalState, ApprovalState | "gone">>>>> = {
  approve: { waiting: "verifying" },
  decline: { waiting: "cancelled" },
  reconcile: { unconfirmed: "reconciling" },
  close: { deleted: "gone", cancelled: "gone", stale: "gone", failed: "gone", unconfirmed: "gone" },
}

/** Nothing comes back for a choice that the state doesn't offer. An approval that came too late is stale. */
export function nextState(state: ApprovalState, choice: Choice, inTime: boolean): ApprovalState | "gone" | undefined {
  const next = NEXT[choice][state]
  return next === "verifying" && !inTime ? "stale" : next
}

/** True while another request has to wait. An unconfirmed delete stays until the member put it away. */
export function isOpen(state: ApprovalState): boolean {
  return state === "waiting" || state === "verifying" || state === "reconciling" || state === "unconfirmed"
}
