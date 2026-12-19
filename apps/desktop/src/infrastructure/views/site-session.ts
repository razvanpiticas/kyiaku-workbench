import { accountIn, accountOf, type ProductDescriptor } from "@workbench/products"
import { session, type Session } from "electron"
import { z } from "zod"

/** The sites answer null, or a session without a token, when nobody is signed in any more. */
const sessionSchema = z.object({ accessToken: z.string().min(1).optional() }).nullable()

/** A product's answer to the member who is signed in to its site. */
export interface MemberAnswer {
  readonly response: Response
  /** The member's account. Missing when the token doesn't say it. */
  readonly account?: string | undefined
}

/** The only browser storage a product's site can reach. */
export function partitionOf(product: string): string {
  return `persist:${product}`
}

/**
 * Asks a product one question as the member who is signed in to its site. The site's token is used for this one question
 * to the same product, and is neither kept, logged nor given to anything else. Nothing comes back when nobody is signed in.
 */
export async function askAsMember(product: ProductDescriptor, address: string, signal: AbortSignal): Promise<MemberAnswer | undefined> {
  const realm = realmOf(product)
  const token = await tokenOf(product, realm, signal)
  if (token === undefined) return undefined
  const response = await realm.fetch(address, { signal, credentials: "omit", cache: "no-store", headers: { authorization: `Bearer ${token}` } })
  return { response, account: accountIn(token)?.id }
}

/** The id of the account that is signed in on the site, or nothing. */
export async function accountOn(product: ProductDescriptor, signal: AbortSignal): Promise<string | undefined> {
  const token = await tokenOf(product, realmOf(product), signal)
  return token === undefined ? undefined : accountOf(token).id
}

function realmOf(product: ProductDescriptor): Session {
  return session.fromPartition(partitionOf(product.id))
}

async function tokenOf(product: ProductDescriptor, realm: Session, signal: AbortSignal): Promise<string | undefined> {
  const signedIn = await realm.fetch(product.session, { signal, credentials: "include", cache: "no-store" })
  if (!signedIn.ok) throw new Error(`${product.id} answered ${signedIn.status} about its session`)
  return sessionSchema.parse(await signedIn.json())?.accessToken
}
