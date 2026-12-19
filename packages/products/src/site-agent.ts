import { landingOf, mayOpen, type ProductDescriptor } from "./descriptor.ts"
import { plainAddress } from "./plain-address.ts"

/** Answers of the site's own server, such as the one that holds the member's access token. */
const SERVER_ROUTE = /^\/api(\/|$)/i

/** The product and exact page an agent may open in the member's tab. Sign-in pages and raw answers aren't among them. */
export function agentPage(products: readonly ProductDescriptor[], webUrl: string): { product: string, address: string } | undefined {
  const product = products.find(({ origin }) => URL.canParse(webUrl) && new URL(webUrl).origin === origin)
  if (!product || !mayOpen(product, webUrl)) return undefined
  const url = new URL(webUrl)
  // Without it the page always loads anew.
  url.hash = ""
  return isOpenToAgents(product, url) ? { product: product.id, address: url.href } : undefined
}

/**
 * True for an address an agent may see. Ask before a page opens and again once it is there, because a link or a
 * redirect leads to more addresses than the one that was asked for.
 */
export function isOpenToAgents(product: ProductDescriptor, url: URL): boolean {
  const plain = plainAddress(url)
  if (!plain || plain.origin !== product.origin || SERVER_ROUTE.test(plain.pathname)) return false
  const landing = landingOf(product, plain)
  return landing === "content" || landing === "public"
}
