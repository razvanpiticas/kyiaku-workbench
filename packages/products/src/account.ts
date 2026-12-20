import { z } from "zod"

const claimsSchema = z.object({
  sub: z.string().min(1),
  preferred_username: z.string().min(1).optional(),
  email: z.string().min(1).optional(),
  /** When the token ends, in seconds since 1970 on the clock of the product's sign-in service. */
  exp: z.number(),
})

/** Who a token belongs to. A product knows the account by the same id everywhere. */
export interface Account {
  readonly id: string
  readonly name: string
}

/** What a product's access token says about itself. It came straight from the product over TLS, so nothing checks its signature here. */
export function readToken(accessToken: string): { readonly account: Account, readonly endsAt: number } {
  const payload = accessToken.split(".")[1] ?? ""
  const binary = atob(payload.replaceAll("-", "+").replaceAll("_", "/"))
  const text = new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0)))
  const { sub, preferred_username: name, email, exp } = claimsSchema.parse(JSON.parse(text))
  return { account: { id: sub, name: name ?? email ?? sub }, endsAt: exp * 1000 }
}
