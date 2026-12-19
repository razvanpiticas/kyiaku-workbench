import { landingOf, type ProductDescriptor } from "./descriptor.ts"
import { plainAddress } from "./plain-address.ts"

/** Everything an agent may do at one product, with a tool or by using the site. Whatever isn't named here is refused. */
export interface AgentActions {
  /** Tools that were looked through and return no secret. The product has to mark them as read-only too. */
  readonly reads: readonly string[]
  /** The ordinary changes of content: the tool that makes one, and what the site sends when somebody makes it by hand. */
  readonly changes: readonly { readonly tool: string, readonly requests: readonly string[] }[]
  /** What the site sends by itself to go on working. A request is written as "METHOD host/path", with * for one name or id. */
  readonly background: readonly string[]
}

export interface SiteRequest {
  readonly method: string
  readonly url: string
}

const READS = new Set(["GET", "HEAD", "OPTIONS"])
/** Signs the member out of the product's identity provider, although the site opens it like a page. */
const ENDS_SIGN_IN = /^\/api\/accounts\/keycloak-session\/end$/i
const NAME_OR_ID = /^[\w-]+$/

/** True for a tool that an agent gets. `marked` says that the product itself calls the tool read-only. */
export function mayUseTool({ reads, changes }: AgentActions, name: string, marked: boolean): boolean {
  return changes.some(({ tool }) => tool === name) || (marked && reads.includes(name))
}

/** True for a request that an agent may cause by using the site. */
export function maySend({ origin, agentActions: { changes, background } }: ProductDescriptor, { method, url }: SiteRequest): boolean {
  const address = new URL(url)
  if (READS.has(method)) return address.origin !== origin || !ENDS_SIGN_IN.test(plainAddress(address)?.pathname ?? "")
  if (address.protocol !== "https:") return false
  const sent = `${method} ${address.host}${address.pathname}`
  return [...background, ...changes.flatMap(({ requests }) => requests)].some(request => fits(sent, request))
}

/** True for a page on the member's way back in. Agents can't use it, so nothing it sends is theirs. */
export function isSigningIn(product: ProductDescriptor, address: string): boolean {
  if (!URL.canParse(address)) return false
  const landing = landingOf(product, new URL(address))
  return landing === "passing" || landing === "signIn"
}

function fits(sent: string, request: string): boolean {
  const parts = sent.split("/")
  const expected = request.split("/")
  return parts.length === expected.length
    && expected.every((part, index) => part === "*" ? NAME_OR_ID.test(parts[index] ?? "") : part === parts[index])
}
