import type { ProductDescriptor } from "@workbench/products"
import { z } from "zod"

import type { Memberships, Standing } from "../../application/realm-access.ts"
import { accountOn, askAsMember } from "./site-session.ts"

const membershipSchema = z.object({ hasTenant: z.boolean() })

interface Answer {
  readonly standing: Standing
  readonly account?: string | undefined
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
  readonly #products: readonly ProductDescriptor[]
  readonly #identified: (product: string, account: string | undefined) => void

  constructor(products: readonly ProductDescriptor[], identified: (product: string, account: string | undefined) => void) {
    this.#products = products
    this.#identified = identified
  }

  async read(id: string): Promise<Standing> {
    const { standing, account } = await this.#ask(this.#product(id))
    this.#identified(id, account)
    return standing
  }

  /** The id of the account that is signed in on the site, or nothing. */
  account(id: string): Promise<string | undefined> {
    return accountOn(this.#product(id), AbortSignal.timeout(TIMEOUT_MS))
  }

  async #ask(product: ProductDescriptor): Promise<Answer> {
    const answer = await askAsMember(product, product.membership, AbortSignal.timeout(TIMEOUT_MS))
    if (!answer) return { standing: "signedOut" }
    const { response, account } = answer
    if (response.status === UNAUTHORIZED) return { standing: "signedOut" }
    if (response.status === FORBIDDEN) return { standing: "refused" }
    // The product knows the account and can't name its organisation. The site itself still opens for it.
    if (response.status === CONFLICT) return { standing: "signedIn", account }
    if (!response.ok) throw new Error(`${product.id} answered ${response.status} about the membership`)
    const { hasTenant } = membershipSchema.parse(await response.json())
    return hasTenant ? { standing: "signedIn", account } : { standing: "refused" }
  }

  #product(id: string): ProductDescriptor {
    const product = this.#products.find(candidate => candidate.id === id)
    if (!product) throw new Error(`Unknown product ${id}`)
    return product
  }
}
