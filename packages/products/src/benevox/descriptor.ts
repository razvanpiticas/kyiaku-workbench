import type { ProductDescriptor } from "../descriptor.ts"

export const benevox: ProductDescriptor = {
  id: "benevox",
  label: "Benevox",
  origin: "https://benevox.dev",
  home: "https://benevox.dev/dashboard",
  identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/benevox/" },
  session: "https://benevox.dev/api/auth/session",
  membership: "https://gateway.benevox.dev/tenancy/me",
}
