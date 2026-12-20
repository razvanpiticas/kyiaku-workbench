import type { OpenDecision } from "@workbench/contracts"

import type { Approval } from "./approval.ts"

/** The delete that the member still has to decide about, or whose outcome they didn't see yet. */
export function openDecision({ current }: Pick<Approval, "current">): OpenDecision | undefined {
  if (!current) return undefined
  const { id, code, state } = current
  switch (state) {
    case "waiting": return { kind: "question", id, code }
    case "verifying":
    case "reconciling": return { kind: "deleting", id, code }
    default: return undefined
  }
}
