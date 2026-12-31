import type { ProductDescriptor } from "../descriptor.ts"
import { mentatFocus } from "./focus.ts"
import { mentatReads } from "./reads.ts"

export const mentat: ProductDescriptor = {
  id: "mentat",
  label: "Mentat",
  origin: "https://mentat.business",
  home: "https://mentat.business/dashboard",
  landing: "https://mentat.business/",
  identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/mentat/" },
  session: "https://mentat.business/api/auth/session",
  accounts: "https://mentat.business/api/accounts",
  membership: "https://gateway.mentat.business/tenancy/me",
  toolServer: "https://mcp.mentat.business/mcp",
  runners: [
    { id: "mentat", url: "https://gateway.mentat.business/business-intelligence/routine-runner" },
    { id: "mentat-platform", url: "https://gateway.mentat.business/opportunity-scanner/routine-runner", adminOnly: true },
  ],
  routinesPer: "project",
  pluginEntry: { marker: "mentat", task: "Mentat", folder: "Mentat" },
  reads: mentatReads,
  memberOnly: {
    // Only platform administrators have the scanner, and a scan costs money.
    platform: ["gateway.mentat.business/business-intelligence/platform/**", "gateway.mentat.business/opportunity-scanner/**"],
  },
  focus: mentatFocus,
}
