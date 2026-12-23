import type { ProductDescriptor } from "../descriptor.ts"
import { benevoxFocus } from "./focus.ts"
import { benevoxReads } from "./reads.ts"

export const benevox: ProductDescriptor = {
  id: "benevox",
  label: "Benevox",
  origin: "https://benevox.dev",
  home: "https://benevox.dev/dashboard",
  landing: "https://benevox.dev/",
  identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/benevox/" },
  session: "https://benevox.dev/api/auth/session",
  membership: "https://gateway.benevox.dev/tenancy/me",
  toolServer: "https://mcp.benevox.dev/mcp",
  runners: [{ id: "benevox", url: "https://gateway.benevox.dev/studio/routine-runner" }],
  pluginEntry: { marker: "benevox", task: "Benevox", folder: "Benevox" },
  reads: benevoxReads,
  memberOnly: {
    platform: ["gateway.benevox.dev/studio/platform/**"],
  },
  focus: benevoxFocus,
}
