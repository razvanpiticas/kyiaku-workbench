import type { ProductDescriptor } from "../descriptor.ts"
import { fusekiAccess } from "./access.ts"
import { fusekiActions } from "./agent-actions.ts"
import { fusekiFocus } from "./focus.ts"

export const fuseki: ProductDescriptor = {
  id: "fuseki",
  label: "Fuseki",
  origin: "https://fuseki.dev",
  home: "https://fuseki.dev/dashboard",
  landing: "https://fuseki.dev/",
  identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/fuseki/" },
  session: "https://fuseki.dev/api/auth/session",
  membership: "https://gateway.fuseki.dev/tenancy/me",
  toolServer: "https://mcp.fuseki.dev",
  agentAccess: fusekiAccess,
  agentActions: fusekiActions,
  focus: fusekiFocus,
}
