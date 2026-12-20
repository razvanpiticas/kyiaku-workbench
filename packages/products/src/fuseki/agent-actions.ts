import type { AgentActions } from "../agent-actions.ts"

const SERVICE = "gateway.fuseki.dev/projectmanagement"

export const fusekiActions: AgentActions = {
  changes: [
    `POST ${SERVICE}/projects/*/work-items`,
    `PATCH ${SERVICE}/work-items/*`,
    `POST ${SERVICE}/work-items/*/comments`,
    // An item moves to another column of its board, or to another place in the order.
    `POST ${SERVICE}/work-items/*/transition`,
    `PATCH ${SERVICE}/work-items/*/rank`,
    `DELETE ${SERVICE}/work-items/*`,
  ],
  // Renews the member's session.
  background: ["POST fuseki.dev/api/auth/session"],
}
