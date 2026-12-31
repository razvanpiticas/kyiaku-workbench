import type { ProductDescriptor } from "../descriptor.ts"
import { fusekiFocus } from "./focus.ts"
import { fusekiReads } from "./reads.ts"

export const fuseki: ProductDescriptor = {
  id: "fuseki",
  label: "Fuseki",
  origin: "https://fuseki.dev",
  home: "https://fuseki.dev/dashboard",
  landing: "https://fuseki.dev/",
  identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/fuseki/" },
  session: "https://fuseki.dev/api/auth/session",
  accounts: "https://fuseki.dev/api/accounts",
  membership: "https://gateway.fuseki.dev/tenancy/me",
  toolServer: "https://mcp.fuseki.dev/mcp",
  runners: [{ id: "fuseki", url: "https://gateway.fuseki.dev/projectmanagement/routine-runner" }],
  routinesPer: "project",
  pluginEntry: { marker: "fuseki", task: "Fuseki", folder: "Fuseki" },
  reads: fusekiReads,
  memberOnly: {
    people: ["gateway.fuseki.dev/projectmanagement/projects/*/members/**", "gateway.fuseki.dev/projectmanagement/teams/*/members/**"],
    platform: ["gateway.fuseki.dev/projectmanagement/platform/**", "gateway.fuseki.dev/projectmanagement/admin/**"],
  },
  focus: fusekiFocus,
}
