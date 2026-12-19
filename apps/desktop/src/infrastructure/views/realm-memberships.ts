import type { ProductDescriptor } from "@workbench/products"
import { z } from "zod"

import type { Memberships, Standing } from "../../application/realm-access.ts"
import { askAsMember } from "./site-session.ts"

const membershipSchema = z.object({ hasTenant: z.boolean() })

const UNAUTHORIZED = 401
const FORBIDDEN = 403
const CONFLICT = 409
const TIMEOUT_MS = 15_000

/** Asks a product who is signed in to its own site. */
export class RealmMemberships implements Memberships {
  readonly #products: readonly ProductDescriptor[]

  constructor(products: readonly ProductDescriptor[]) {
    this.#products = products
  }

  async read(id: string): Promise<Standing> {
    const product = this.#products.find(candidate => candidate.id === id)
    if (!product) throw new Error(`Unknown product ${id}`)
    const membership = await askAsMember(product, product.membership, AbortSignal.timeout(TIMEOUT_MS))
    if (!membership) return "signedOut"
    if (membership.status === UNAUTHORIZED) return "signedOut"
    if (membership.status === FORBIDDEN) return "refused"
    // The product knows the account and can't name its organisation. The site itself still opens for it.
    if (membership.status === CONFLICT) return "signedIn"
    if (!membership.ok) throw new Error(`${id} answered ${membership.status} about the membership`)
    return membershipSchema.parse(await membership.json()).hasTenant ? "signedIn" : "refused"
  }
}
