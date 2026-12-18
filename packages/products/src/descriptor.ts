/** What Workbench knows about one product site. */
export interface ProductDescriptor {
  readonly id: string
  readonly label: string
  /** The only origin whose pages belong to the product. */
  readonly origin: string
  /** Page that sends a signed-out member to the product's own sign-in and returns afterwards. */
  readonly home: string
  readonly identity: { readonly origin: string, readonly path: string }
}

/** True for the product's own pages and its own sign-in realm, compared by exact origin. */
export function mayOpen(product: ProductDescriptor, address: string): boolean {
  if (!URL.canParse(address)) return false
  const url = new URL(address)
  if (url.username || url.password) return false
  return url.origin === product.origin || isSignIn(product, url)
}

/** True for a page of the product's own sign-in realm. */
export function isSignIn({ identity }: ProductDescriptor, url: URL): boolean {
  return url.origin === identity.origin && url.pathname.startsWith(identity.path)
}
