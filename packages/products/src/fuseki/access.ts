import type { AgentAccess } from "../access.ts"
import { readFusekiProjects, readFusekiRoutines } from "./routines.ts"

/** A reference code starts with the key of its project. */
const REFERENCE_CODE = /^([A-Z][A-Z0-9]*)-\d+$/

export const fusekiAccess: AgentAccess = {
  endpoint: "https://mcp.fuseki.dev/mcp",
  issuer: "https://keycloak.quantarcane.io/realms/fuseki",
  clientId: "fuseki-agent-client",
  callback: "http://127.0.0.1:8123/callback",
  read: { name: "list_projects", arguments: {} },
  routines: readFusekiRoutines,
  projects: readFusekiProjects,
  projectField: "projectKey",
  projectOf: ({ referenceCode }) => typeof referenceCode === "string" ? REFERENCE_CODE.exec(referenceCode)?.[1] : undefined,
}
