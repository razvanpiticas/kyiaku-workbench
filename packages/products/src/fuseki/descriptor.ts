import type { ProductDescriptor } from "../descriptor.ts"

export const fuseki: ProductDescriptor = {
  id: "fuseki",
  label: "Fuseki",
  origin: "https://fuseki.dev",
  home: "https://fuseki.dev/dashboard",
  identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/fuseki/" },
}
