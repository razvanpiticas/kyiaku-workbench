import { landingOf, type ProductDescriptor } from "./descriptor.ts"
import { plainAddress } from "./plain-address.ts"

/**
 * What stays the member's on every site, in the words that follow "only the member can". Publishing isn't among them: the
 * owner let an agent's clicks publish (21 December).
 */
export const MEMBER_ONLY = {
  billing: "change payments and billing",
  people: "invite or remove people or change their roles",
  platform: "administer the platform",
  account: "sign in, sign out or switch the account",
  method: "change how the agents work",
  fonts: "say that a font may be used",
  looks: "decide what a look keeps",
} as const
export type MemberOnly = keyof typeof MEMBER_ONLY

/** The service addresses behind it, as "host/path" with * for one name or id and ** for everything below. */
export type MemberOnlyAddresses = Readonly<Partial<Record<MemberOnly, readonly string[]>>>

export interface SiteRequest {
  readonly method: string
  readonly url: string
}

const READS = new Set(["GET", "HEAD", "OPTIONS"])
/** Signs the member out of the product's identity provider, although the site opens it like a page. */
const END_OF_SIGN_IN = "/api/accounts/keycloak-session/end"
/** The site renews the member's sign-in there by itself. */
const RENEWAL = "/api/auth/session"

/**
 * Names what a request would do that only the member may cause. Everything else that the signed-in account can do on the
 * site passes, whoever causes it. Nothing comes back for that.
 */
export function memberOnly(product: ProductDescriptor, { method, url }: SiteRequest): MemberOnly | undefined {
  const address = new URL(url)
  const { hostname, pathname } = plainAddress(address) ?? address
  // The services take any case and a slash at the end for the same address.
  const path = pathname.toLowerCase().replace(/\/$/, "")
  const isOwn = hostname === new URL(product.origin).hostname
  if (READS.has(method)) return isOwn && path === END_OF_SIGN_IN ? "account" : undefined
  if (isOwn && path === RENEWAL) return undefined
  const sent = `${hostname}${path}`
  return [common(product), product.memberOnly].flatMap(addresses => Object.entries(addresses) as [MemberOnly, readonly string[]][])
    .find(([, patterns]) => patterns.some(pattern => fits(sent, pattern)))?.[0]
}

/** All three sites have the same organisation service and sign-in. */
function common({ origin, identity, membership }: ProductDescriptor): Required<MemberOnlyAddresses> {
  const [site, service] = [new URL(origin).hostname, `${new URL(membership).hostname}/tenancy`]
  return {
    billing: [`${service}/billing/**`],
    people: [`${service}/invitations/**`, `${service}/memberships/**`],
    platform: [`${service}/platform/**`],
    account: [`${site}/api/accounts/**`, `${site}/api/auth/**`, `${new URL(identity.origin).hostname}/**`],
    // What else stays the member's, each product says itself.
    method: [],
    fonts: [],
    looks: [],
  }
}

function fits(sent: string, pattern: string): boolean {
  const isOpen = pattern.endsWith("/**")
  const expected = (isOpen ? pattern.slice(0, -"/**".length) : pattern).toLowerCase().split("/")
  const parts = sent.split("/")
  return (isOpen ? parts.length >= expected.length : parts.length === expected.length) && expected.every((part, index) => part === "*" || part === parts[index])
}

/** True for a request that changes something, other than the renewal of the sign-in that a site sends by itself. */
export function isChange(product: ProductDescriptor, { method, url }: SiteRequest): boolean {
  if (READS.has(method)) return false
  const address = new URL(url)
  const { hostname, pathname } = plainAddress(address) ?? address
  return hostname !== new URL(product.origin).hostname || pathname.toLowerCase().replace(/\/$/, "") !== RENEWAL
}

/** True for a page on the member's way back in. Agents can't use it, so nothing it sends is theirs. */
export function isSigningIn(product: ProductDescriptor, address: string): boolean {
  if (!URL.canParse(address)) return false
  const landing = landingOf(product, new URL(address))
  return landing === "passing" || landing === "signIn"
}
