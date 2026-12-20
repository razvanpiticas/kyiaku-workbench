import type { AgentActions } from "../agent-actions.ts"

const SERVICE = "gateway.mentat.business/business-intelligence"

export const mentatActions: AgentActions = {
  // A customer segment is an entry too.
  changes: [
    `POST ${SERVICE}/projects/*/entries`,
    `PATCH ${SERVICE}/projects/*/entries/*`,
    `PUT ${SERVICE}/projects/*/entries/*/status`,
    `DELETE ${SERVICE}/projects/*/entries/*`,
  ],
  background: [
    // Renews the member's session.
    "POST mentat.business/api/auth/session",
    // Remembers the project the member looked at last.
    `PUT ${SERVICE}/me/selection`,
  ],
}
