import type { Profile } from "@workbench/contracts"
import { agentPage, deletionIn, PRODUCTS, type ProductDescriptor, type SiteRequest } from "@workbench/products"

import { AgentDeletes } from "../application/agent-deletes.ts"
import type { Approval } from "../application/approval.ts"
import { Compare } from "../application/compare.ts"
import type { Metrics } from "../application/metrics.ts"
import { PageTools } from "../application/page-tools.ts"
import type { RealmAccess } from "../application/realm-access.ts"
import type { RevealChange } from "../application/reveal-change.ts"
import type { GrantedDeletions } from "../infrastructure/access/granted-deletions.ts"
import { GrantedSource } from "../infrastructure/access/granted-source.ts"
import type { SentDeletes } from "../infrastructure/access/sent-deletes.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import type { SessionServer } from "../infrastructure/session/session-links.ts"
import { SiteDebuggers } from "../infrastructure/views/debugger.ts"
import type { RealmMemberships } from "../infrastructure/views/realm-memberships.ts"
import type { RealmViews } from "../infrastructure/views/realm-view.ts"
import { Bridge } from "../presentation/bridge.ts"
import { createDeletions, type AgentAccessLine } from "./agent-access.ts"

interface SessionParts {
  readonly access: AgentAccessLine
  readonly realms: RealmAccess
  readonly reveals: RevealChange
  readonly views: RealmViews
  readonly memberships: RealmMemberships
  readonly approval: Approval
  readonly sent: SentDeletes
  readonly metrics: Metrics
}

/** The tools of one session: the page the member sees, and the products its own agent has access to. */
export function serveSession(profile: Profile, { access, realms, reveals, views, memberships, approval, sent, metrics }: SessionParts): SessionServer {
  const deletes = new AgentDeletes(approval)
  const deletions = new Map<string, GrantedDeletions>()
  const sources = PRODUCTS.flatMap(({ agentAccess, ...found }) => {
    if (!agentAccess) return []
    const product = { ...found, agentAccess }
    const source: GrantedSource = new GrantedSource({
      ...access,
      product,
      profile,
      used: account => metrics.used(product.id, account),
      failed: (name, error) => console.error(`using ${name} for an agent failed: ${safeCause(error)}`),
      remove: (target, signal) => deletes.fromTool(deletion, target, signal),
    })
    const deletion = createDeletions({ product, profile, source, sent })
    deletions.set(product.id, deletion)
    return [source]
  })
  const askMember = (product: ProductDescriptor, request: SiteRequest) => {
    const target = deletionIn(product, request)
    const deletion = deletions.get(product.id)
    return target && deletion && deletes.fromSite(deletion, target, {
      isSignedIn: async account => await memberships.account(product.id) === account,
      refresh: () => views.refresh(product.id),
    })
  }
  const pages = new PageTools({
    realms,
    drivers: new SiteDebuggers(views, askMember),
    reveals,
    findPage: webUrl => agentPage(PRODUCTS, webUrl),
    log: { failure: error => console.error(`using a page for an agent failed: ${safeCause(error)}`) },
  })
  const bridge = new Bridge({
    version: access.version,
    pages,
    compare: new Compare(sources, change => pages.saved(change)),
    failed: error => console.error(`a session's tools failed: ${safeCause(error)}`),
  })
  const unwatch = access.grants.watch(({ profile: { agent }, product }) => {
    if (agent !== profile.agent) return
    sources.find(source => source.product === product)?.forget()
    bridge.toolsChanged()
  })
  return {
    serve: caller => bridge.serve(caller),
    close: () => {
      unwatch()
      deletes.close()
      return bridge.close()
    },
  }
}
