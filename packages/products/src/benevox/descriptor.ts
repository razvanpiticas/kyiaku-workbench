import type { ProductDescriptor } from "../descriptor.ts"
import { benevoxFocusAt, isProjectPage, PROJECT_ROUTE } from "./focus.ts"
import { benevoxReads } from "./reads.ts"

/** Where one installation of Benevox answers. */
export interface BenevoxAddresses {
  readonly site: string
  readonly gateway: string
  readonly toolServer: string
}

const LIVE: BenevoxAddresses = {
  site: "https://benevox.dev",
  gateway: "https://gateway.benevox.dev",
  toolServer: "https://mcp.benevox.dev/mcp",
}

/** Every installation signs its members in at the same realm. */
export function benevoxAt({ site, gateway, toolServer }: BenevoxAddresses): ProductDescriptor {
  return {
    id: "benevox",
    label: "Benevox",
    origin: site,
    home: `${site}/dashboard`,
    landing: `${site}/`,
    identity: { origin: "https://keycloak.quantarcane.io", path: "/realms/benevox/" },
    session: `${site}/api/auth/session`,
    accounts: `${site}/api/accounts`,
    membership: `${gateway}/tenancy/me`,
    toolServer,
    runners: [{ id: "benevox", url: `${gateway}/studio/routine-runner` }],
    routinesPer: "channel",
    pluginEntry: { marker: "benevox", task: "Benevox", folder: "Benevox" },
    reads: benevoxReads,
    memberOnly: {
      platform: [`${new URL(gateway).hostname}/studio/platform/**`],
      method: [`${new URL(gateway).hostname}/studio/method/**`, `${new URL(gateway).hostname}/studio/insights/*/apply`, `${new URL(gateway).hostname}/studio/insights/*/reject`],
      fonts: [`${new URL(gateway).hostname}/studio/looks/fonts/yes`],
      looks: [
        `${new URL(gateway).hostname}/studio/looks/*/decide`,
        `${new URL(gateway).hostname}/studio/looks/*/proposals/*/choose`,
        `${new URL(gateway).hostname}/studio/looks/*/removal`,
        `${new URL(gateway).hostname}/studio/looks/*/pieces/*/removal`,
        `${new URL(gateway).hostname}/studio/looks/fonts/*/removal`,
        `${new URL(gateway).hostname}/studio/edit-templates/*/removal`,
      ],
    },
    focus: benevoxFocusAt({ site, gateway }),
    videos: { writeAccess: `${gateway}/tenancy/write-access`, plans: `${site}/dashboard/billing`, projectPage: projectId => `${site}${PROJECT_ROUTE}${projectId}`, isProjectPage },
    fullscreen: true,
  }
}

export const benevox = benevoxAt(LIVE)
