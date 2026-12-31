import type { ProductDescriptor } from "@workbench/products"
import { z } from "zod"

import type { Membership, Memberships } from "../../application/realm-access.ts"
import type { SiteAccess } from "../access/site-access.ts"
import { askAs } from "./site-session.ts"

const membershipSchema = z.object({ hasTenant: z.boolean() })

/** One product, and who is signed in to its site. */
export interface SignedInSite {
  readonly product: ProductDescriptor
  readonly access: SiteAccess
}

const UNAUTHORIZED = 401
const FORBIDDEN = 403
const CONFLICT = 409
const TIMEOUT_MS = 15_000

/**
 * Asks a product who is signed in to its own site. `identified` hears the identifier of the account that was admitted,
 * which the product's agent server knows as well, and nothing in place of one that wasn't.
 */
export class RealmMemberships implements Memberships {
  readonly #sites: readonly SignedInSite[]
  readonly #identified: (product: string, account: string | undefined) => void

  constructor(sites: readonly SignedInSite[], identified: (product: string, account: string | undefined) => void) {
    this.#sites = sites
    this.#identified = identified
  }

  async read(id: string): Promise<Membership> {
    const site = this.#sites.find(({ product }) => product.id === id)
    if (!site) throw new Error(`Unknown product ${id}`)
    const membership = await this.#ask(site)
    this.#identified(id, membership.account?.id)
    return membership
  }

  async #ask({ product, access }: SignedInSite): Promise<Membership> {
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    access.open()
    const pass = await access.pass(signal)
    if (!pass) return { standing: "signedOut" }
    const { account } = pass
    const response = await askAs(pass, product, product.membership, signal)
    if (response.status === UNAUTHORIZED) {
      access.refused(pass.accessToken)
      return { standing: "signedOut" }
    }
    if (response.status === FORBIDDEN) return { standing: "refused" }
    // The product knows the account and can't name its organisation. The site itself still opens for it.
    if (response.status === CONFLICT) return { standing: "signedIn", account }
    if (!response.ok) throw new Error(`${product.id} answered ${response.status} about the membership`)
    const { hasTenant } = membershipSchema.parse(await response.json())
    // The product's own administrators work on all of it, and needn't belong to an organisation.
    return hasTenant || pass.isAdministrator ? { standing: "signedIn", account } : { standing: "refused" }
  }
}
