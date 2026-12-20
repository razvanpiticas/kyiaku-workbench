import { AGENT, DEFAULT_PROFILE_ID, toolSchema, type HostEvent, type Profile } from "@workbench/contracts"
import { PRODUCTS, type AgentProduct, type Fetch } from "@workbench/products"
import { app, shell, type Session as ElectronSession } from "electron"

import type { Unanswered } from "../application/approval.ts"
import { Connections } from "../application/connections.ts"
import { AccessTool } from "../infrastructure/access/access-tool.ts"
import { BrowserSignIn } from "../infrastructure/access/browser-answer.ts"
import { GrantedDeletions } from "../infrastructure/access/granted-deletions.ts"
import { GrantedSource } from "../infrastructure/access/granted-source.ts"
import { GrantStore } from "../infrastructure/access/grant-store.ts"
import { LiveGrants } from "../infrastructure/access/live-grants.ts"
import type { SentDeletes } from "../infrastructure/access/sent-deletes.ts"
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

interface AgentDeletionsRequest {
  readonly product: AgentProduct & { readonly id: string, readonly label: string }
  readonly profile: Profile
  readonly source: GrantedSource
  readonly sent: SentDeletes
}

export function createDeletions({ product, profile, source, sent }: AgentDeletionsRequest): GrantedDeletions {
  return new GrantedDeletions({
    product, profile, source, sent, now: () => new Date(),
    unclosed: error => console.error(`closing an approved delete of ${product.id} failed: ${safeCause(error)}`),
  })
}

/** Deletes that the member approved before Workbench closed, and whose outcome nobody read. No session is needed to look them up. */
export function unansweredDeletes(sent: SentDeletes, access: AgentAccessLine): Unanswered[] {
  return sent.all.flatMap(({ product: id, profile, account, project, record, code, key, sentAtUtc }) => {
    const found = PRODUCTS.find(product => product.id === id)
    if (!found?.agentAccess || !found.agentActions.deletion) return []
    const product = { ...found, agentAccess: found.agentAccess }
    const source = new GrantedSource({
      ...access, product, profile,
      used: () => undefined,
      failed: (name, error) => console.error(`looking up an approved delete of ${name} failed: ${safeCause(error)}`),
      remove: () => Promise.reject(new Error("Nothing is deleted outside a session")),
    })
    return [{
      key,
      source: createDeletions({ product, profile, source, sent }),
      review: {
        target: { project, record }, project, account: { id: account, name: account },
        // The title was never kept, so the record goes by its short name.
        record: { title: code, code, revision: "", changedAtUtc: sentAtUtc },
      },
    }]
  })
}
