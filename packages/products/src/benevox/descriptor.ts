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
  reads: benevoxReads,
  // Benevox has no ordinary change, so an agent can look around on its site and save nothing there.
  agentActions: {
    changes: [],
    background: [
      // Renews the member's session.
      "POST benevox.dev/api/auth/session",
      // Remembers the channel the member looked at last.
      "PUT gateway.benevox.dev/studio/me/selection",
    ],
  },
  focus: benevoxFocus,
}
