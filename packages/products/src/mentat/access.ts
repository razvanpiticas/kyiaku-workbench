import type { AgentAccess } from "../access.ts"
import { readMentatProjects, readMentatRoutines } from "./routines.ts"

export const mentatAccess: AgentAccess = {
  endpoint: "https://mcp.mentat.business/mcp",
  issuer: "https://keycloak.quantarcane.io/realms/mentat",
  clientId: "mentat-public-client",
  callback: "http://127.0.0.1:8125/callback",
  read: { name: "list_portfolios", arguments: { request: { pageSize: 1 } } },
  routines: readMentatRoutines,
  projects: readMentatProjects,
  projectField: "projectId",
  ignoresProject: ["get_history"],
}
