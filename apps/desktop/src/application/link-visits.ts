import type { Actor, RealmAccess } from "./realm-access.ts"

/** The longest that a page may take to open. Its tab says why it didn't. */
const PAGE_TIMEOUT_MS = 30_000

const MEMBER: Actor = "member"

interface LinkVisitsDependencies {
  readonly realms: Pick<RealmAccess, "admits" | "open" | "signIn" | "visit">
  /** Whether the product's tab shows this page already. */
  readonly isAt: (product: string, address: string) => boolean
  /** The window must show the sites, whatever screen covers them. */
  readonly showSites: () => void
  readonly failed: (product: string, error: unknown) => void
}

/**
 * Opens the page that a link outside of Workbench asked for, in the product's own tab. While nobody is signed in there, the
 * site's sign-in comes first, and the page opens once the product confirmed the member.
 */
export class LinkVisits {
  readonly #deps: LinkVisitsDependencies
  /** The page that waits for the member. A newer link takes its place. */
  #waiting: { readonly product: string, readonly address: string } | undefined

  constructor(deps: LinkVisitsDependencies) {
    this.#deps = deps
  }

  open(product: string, address: string): void {
    this.#deps.showSites()
    this.#waiting = { product, address }
    if (this.#deps.realms.admits(product)) this.#visit()
    else this.#deps.realms.signIn(product)
  }

  /** A product confirmed the member, or no longer does. */
  memberChanged(): void {
    // Not from inside the change, which is still being told to everybody.
    if (this.#waiting && this.#deps.realms.admits(this.#waiting.product)) queueMicrotask(() => this.#visit())
  }

  #visit(): void {
    if (!this.#waiting) return
    const { product, address } = this.#waiting
    this.#waiting = undefined
    // Loaded again, a video that plays would stop.
    if (this.#deps.isAt(product, address)) {
      this.#deps.realms.open(product)
      return
    }
    const limit = AbortSignal.timeout(PAGE_TIMEOUT_MS)
    void this.#deps.realms.visit(product, address, MEMBER, limit).catch((error: unknown) => {
      if (!limit.aborted) this.#deps.failed(product, error)
    })
  }
}
