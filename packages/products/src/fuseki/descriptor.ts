import type { ProductDescriptor } from "../descriptor.ts"
import { fusekiAccess } from "./access.ts"

export const fuseki: ProductDescriptor = {
  id: "fuseki",
  label: "Fuseki",
  origin: "https://fuseki.dev",
  home: "https://fuseki.dev/dashboard",
  identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/fuseki/" },
  session: "https://fuseki.dev/api/auth/session",
  membership: "https://gateway.fuseki.dev/tenancy/me",
  agentAccess: fusekiAccess,
}
