import { AGENT, DEFAULT_PROFILE_ID, toolSchema, type HostEvent } from "@workbench/contracts"
import { PRODUCTS, type Fetch } from "@workbench/products"
import { app, shell, type Session as ElectronSession } from "electron"

import { Connections } from "../application/connections.ts"
import { AccessTool } from "../infrastructure/access/access-tool.ts"
import { BrowserSignIn } from "../infrastructure/access/browser-answer.ts"
import { GrantStore } from "../infrastructure/access/grant-store.ts"
import { LiveGrants } from "../infrastructure/access/live-grants.ts"
import { systemVault } from "../infrastructure/access/system-vault.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"

export interface AgentAccessLine {
  readonly grants: LiveGrants
  readonly fetch: Fetch
  readonly version: string
}

/**
 * What every use of an agent's access shares: its grants, and requests that carry nothing of the member's sign-ins. None
 * leaves before `proven`, because a version that is stopped while it renews a grant would lose the access with it.
 */
export async function createAgentAccess(folder: string, network: ElectronSession, proven: Promise<unknown>): Promise<AgentAccessLine> {
  const store = new GrantStore(folder, systemVault, error => console.error(`reading an agent's access failed: ${safeCause(error)}`))
  await store.removeUnprotected()
  return {
    grants: new LiveGrants(store),
    fetch: async (url, init) => {
      await proven
      return network.fetch(String(url), { ...init, credentials: "omit", cache: "no-store" })
    },
    version: app.getVersion(),
  }
}

/** The products an agent can get its own access to. Their sign-ins share one browser, so only one waits at a time. */
export function createAccessTools(access: AgentAccessLine): AccessTool[] {
  const deps = { ...access, browser: new BrowserSignIn(), openExternal: (url: string) => shell.openExternal(url) }
  return PRODUCTS.flatMap(({ id, agentAccess }) => agentAccess ? [new AccessTool(toolSchema.parse(id), agentAccess, deps)] : [])
}

/** Follows which agents were never connected to a product, from the first moment on. */
export function createConnections({ grants }: AgentAccessLine, publish: (event: HostEvent) => void): Connections {
  const connections = new Connections({
    pairs: Object.values(AGENT).flatMap(agent => PRODUCTS.flatMap(({ id, agentAccess }) =>
      agentAccess ? [{ profile: { agent, profileId: DEFAULT_PROFILE_ID }, product: toolSchema.parse(id) }] : [])),
    isGiven: pair => grants.isGiven(pair),
    publish,
    failed: error => console.error(`looking for an agent's access failed: ${safeCause(error)}`),
  })
  grants.watch(() => void connections.refresh())
  void connections.refresh()
  return connections
}
