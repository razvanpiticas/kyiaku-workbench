import type { AgentAccess } from "../access.ts"
import { projectOfCode } from "./reference-code.ts"
import { readFusekiProjects, readFusekiRoutines } from "./routines.ts"

export const fusekiAccess: AgentAccess = {
  endpoint: "https://mcp.fuseki.dev/mcp",
  issuer: "https://keycloak.quantarcane.io/realms/fuseki",
  clientId: "fuseki-agent-client",
  callback: "http://127.0.0.1:8123/callback",
  read: { name: "list_projects", arguments: {} },
  routines: readFusekiRoutines,
  projects: readFusekiProjects,
  projectField: "projectKey",
  projectOf: ({ referenceCode }) => typeof referenceCode === "string" ? projectOfCode(referenceCode) : undefined,
}
