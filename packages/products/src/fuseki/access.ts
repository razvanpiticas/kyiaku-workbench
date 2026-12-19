import type { AgentAccess } from "../access.ts"
import { readFusekiRoutines } from "./routines.ts"

export const fusekiAccess: AgentAccess = {
  endpoint: "https://mcp.fuseki.dev/mcp",
  issuer: "https://keycloak.quantarcane.io/realms/fuseki",
  clientId: "fuseki-agent-client",
  callback: "http://127.0.0.1:8123/callback",
  read: { name: "list_projects", arguments: {} },
  routines: readFusekiRoutines,
}
