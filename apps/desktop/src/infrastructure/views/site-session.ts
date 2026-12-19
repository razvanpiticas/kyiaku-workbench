import type { ProductDescriptor } from "@workbench/products"
import { session, type Session } from "electron"
import { z } from "zod"

/** The sites answer null, or a session without a token, when nobody is signed in any more. */
const sessionSchema = z.object({ accessToken: z.string().min(1).optional() }).nullable()

/** The only browser storage a product's site can reach. */
export function partitionOf(product: string): string {
  return `persist:${product}`
}

/**
 * Asks a product one question as the member who is signed in to its site. The site's token is used for this one question
 * to the same product, and is neither kept, logged nor given to anything else. Nothing comes back when nobody is signed in.
 */
export async function askAsMember(product: ProductDescriptor, address: string, signal: AbortSignal): Promise<Response | undefined> {
  const realm: Session = session.fromPartition(partitionOf(product.id))
  const signedIn = await realm.fetch(product.session, { signal, credentials: "include", cache: "no-store" })
  if (!signedIn.ok) throw new Error(`${product.id} answered ${signedIn.status} about its session`)
  const token = sessionSchema.parse(await signedIn.json())?.accessToken
  if (token === undefined) return undefined
  return realm.fetch(address, { signal, credentials: "omit", cache: "no-store", headers: { authorization: `Bearer ${token}` } })
}
