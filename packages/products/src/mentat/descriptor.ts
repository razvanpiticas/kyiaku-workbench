import type { ProductDescriptor } from "../descriptor.ts"

export const mentat: ProductDescriptor = {
  id: "mentat",
  label: "Mentat",
  origin: "https://mentat.business",
  home: "https://mentat.business/dashboard",
  identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/mentat/" },
}
