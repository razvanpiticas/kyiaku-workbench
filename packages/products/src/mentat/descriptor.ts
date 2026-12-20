import type { ProductDescriptor } from "../descriptor.ts"
import { mentatActions } from "./agent-actions.ts"
import { mentatFocus } from "./focus.ts"
import { mentatReads } from "./reads.ts"

export const mentat: ProductDescriptor = {
  id: "mentat",
  label: "Mentat",
  origin: "https://mentat.business",
  home: "https://mentat.business/dashboard",
  landing: "https://mentat.business/",
  identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/mentat/" },
  session: "https://mentat.business/api/auth/session",
  membership: "https://gateway.mentat.business/tenancy/me",
  toolServer: "https://mcp.mentat.business/mcp",
  reads: mentatReads,
  agentActions: mentatActions,
  focus: mentatFocus,
}
