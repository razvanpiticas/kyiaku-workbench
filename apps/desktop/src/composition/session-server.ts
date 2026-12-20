import type { Profile } from "@workbench/contracts"
import { agentPage, PRODUCTS } from "@workbench/products"

import { Compare } from "../application/compare.ts"
import type { Metrics } from "../application/metrics.ts"
import { PageTools } from "../application/page-tools.ts"
import type { RealmAccess } from "../application/realm-access.ts"
import type { RevealChange } from "../application/reveal-change.ts"
import { GrantedSource } from "../infrastructure/access/granted-source.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import type { SessionServer } from "../infrastructure/session/session-links.ts"
import { SiteDebuggers } from "../infrastructure/views/debugger.ts"
import type { RealmViews } from "../infrastructure/views/realm-view.ts"
import { Bridge } from "../presentation/bridge.ts"
import type { AgentAccessLine } from "./agent-access.ts"

interface SessionParts {
  readonly access: AgentAccessLine
  readonly realms: RealmAccess
  readonly reveals: RevealChange
  readonly views: RealmViews
  readonly metrics: Metrics
}

/** The tools of one session: the page the member sees, and the products its own agent has access to. */
export function serveSession(profile: Profile, { access, realms, reveals, views, metrics }: SessionParts): SessionServer {
  const sources = PRODUCTS.flatMap(({ agentAccess, ...found }) => agentAccess ? [new GrantedSource({
    ...access,
    product: { ...found, agentAccess },
    profile,
    used: account => metrics.used(found.id, account),
    failed: (name, error) => console.error(`using ${name} for an agent failed: ${safeCause(error)}`),
  })] : [])
  const pages = new PageTools({
    realms,
    drivers: new SiteDebuggers(views),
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
      return bridge.close()
    },
  }
}
