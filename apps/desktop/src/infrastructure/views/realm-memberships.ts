import type { ProductDescriptor } from "@workbench/products"
import { session } from "electron"
import { z } from "zod"

import type { Memberships, Standing } from "../../application/realm-access.ts"
import { partitionOf } from "./realm-view.ts"

/** The sites answer null, or a session without a token, when nobody is signed in any more. */
const sessionSchema = z.object({ accessToken: z.string().min(1).optional() }).nullable()
const membershipSchema = z.object({ hasTenant: z.boolean() })

const UNAUTHORIZED = 401
const FORBIDDEN = 403
const CONFLICT = 409
const TIMEOUT_MS = 15_000

/**
 * Asks a product who is signed in to its own site. The product's token is used for this one question to the same
 * product, and is neither kept, logged nor given to anything else.
 */
export class RealmMemberships implements Memberships {
  readonly #products: readonly ProductDescriptor[]

  constructor(products: readonly ProductDescriptor[]) {
    this.#products = products
  }

  async read(id: string): Promise<Standing> {
    const product = this.#products.find(candidate => candidate.id === id)
    if (!product) throw new Error(`Unknown product ${id}`)
    const realm = session.fromPartition(partitionOf(id))
    const signal = AbortSignal.timeout(TIMEOUT_MS)

    const signedIn = await realm.fetch(product.session, { signal, credentials: "include", cache: "no-store" })
    if (!signedIn.ok) throw new Error(`${id} answered ${signedIn.status} about its session`)
    const token = sessionSchema.parse(await signedIn.json())?.accessToken
    if (token === undefined) return "signedOut"

    const membership = await realm.fetch(product.membership, {
      signal, credentials: "omit", cache: "no-store", headers: { authorization: `Bearer ${token}` },
    })
    if (membership.status === UNAUTHORIZED) return "signedOut"
    if (membership.status === FORBIDDEN) return "refused"
    // The product knows the account and can't name its organisation. The site itself still opens for it.
    if (membership.status === CONFLICT) return "signedIn"
    if (!membership.ok) throw new Error(`${id} answered ${membership.status} about the membership`)
    return membershipSchema.parse(await membership.json()).hasTenant ? "signedIn" : "refused"
  }
}
