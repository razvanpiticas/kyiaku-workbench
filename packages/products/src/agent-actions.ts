import { landingOf, type ProductDescriptor } from "./descriptor.ts"
import { plainAddress } from "./plain-address.ts"

/** Everything an agent may do at one product, with a tool or by using the site. Whatever isn't named here is refused. */
export interface AgentActions {
  /** Tools that were looked through and return no secret. The product has to mark them as read-only too. */
  readonly reads: readonly string[]
  /** The ordinary changes of content: the tool that makes one, and what the site sends when somebody makes it by hand. */
  readonly changes: readonly ContentChange[]
  /** What the site sends by itself to go on working. A request is written as "METHOD host/path", with * for one name or id. */
  readonly background: readonly string[]
}

interface ContentChange {
  readonly tool: string
  readonly requests: readonly string[]
  /** Set for a change that takes a record away. An agent asks the member more carefully before it uses such a tool. */
  readonly deletes?: true
}

export interface SiteRequest {
  readonly method: string
  readonly url: string
}

const READS = new Set(["GET", "HEAD", "OPTIONS"])
/** Signs the member out of the product's identity provider, although the site opens it like a page. */
const ENDS_SIGN_IN = /^\/api\/accounts\/keycloak-session\/end$/i

/** True for a tool that an agent gets. `marked` says that the product itself calls the tool read-only. */
export function mayUseTool({ reads, changes }: AgentActions, name: string, marked: boolean): boolean {
  return changes.some(({ tool }) => tool === name) || (marked && reads.includes(name))
}

/** True for a request that an agent may cause by using the site. */
export function maySend({ origin, agentActions: { changes, background } }: ProductDescriptor, { method, url }: SiteRequest): boolean {
  const address = new URL(url)
  if (READS.has(method)) return address.origin !== origin || !ENDS_SIGN_IN.test(plainAddress(address)?.pathname ?? "")
  return matches({ method, url }, [...background, ...changes.flatMap(({ requests }) => requests)])
}

/** True for a request that changes ordinary content, whoever causes it. */
export function isOrdinaryChange({ agentActions: { changes } }: ProductDescriptor, request: SiteRequest): boolean {
  return matches(request, changes.flatMap(({ requests }) => requests))
}

function matches({ method, url }: SiteRequest, requests: readonly string[]): boolean {
  const address = new URL(url)
  const sent = `${method} ${address.host}${address.pathname}`
  return address.protocol === "https:" && requests.some(request => fits(sent, request))
}

const NAME_OR_ID = /^[\w-]+$/

/** True when the request has a name or id in place of each * of the pattern, and is the same otherwise. */
function fits(sent: string, pattern: string): boolean {
  const parts = sent.split("/")
  const expected = pattern.split("/")
  return parts.length === expected.length && expected.every((part, index) => part === "*" ? NAME_OR_ID.test(parts[index] ?? "") : part === parts[index])
}

/** True for a page on the member's way back in. Agents can't use it, so nothing it sends is theirs. */
export function isSigningIn(product: ProductDescriptor, address: string): boolean {
  if (!URL.canParse(address)) return false
  const landing = landingOf(product, new URL(address))
  return landing === "passing" || landing === "signIn"
}
