import {
  discoverAuthorizationServerMetadata, exchangeAuthorization, OAuthError, OAuthErrorCode, refreshAuthorization, startAuthorization,
  type AuthorizationServerMetadata, type OAuthTokens,
} from "@modelcontextprotocol/client"
import { z } from "zod"

import type { AgentAccess } from "./access.ts"

export type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>

/** What Workbench keeps for one agent and product. It replaces nothing in the agent's own profile. */
export const grantSchema = z.strictObject({
  refreshToken: z.string().min(1),
  /** Name of the account that gave the access. */
  account: z.string().min(1),
})
export type Grant = z.infer<typeof grantSchema>

/** A grant that was just confirmed, with the short-lived token for the next requests. */
export interface LiveGrant {
  readonly grant: Grant
  readonly accessToken: string
  /** Seconds until the token ends. */
  readonly expiresIn: number
}

export interface GrantRequest {
  /** Page for the member's own browser. */
  readonly url: string
  /** Comes back with the browser's answer and proves that the answer belongs to this request. */
  readonly state: string
  /** Redeems the browser's answer. Nothing comes back when the member or the product refused. */
  finish(answer: URLSearchParams): Promise<LiveGrant | undefined>
}

/** Offline access outlives the browser's own session, so the member isn't asked again every day. */
const SCOPE = "openid offline_access"

const claimsSchema = z.object({ sub: z.string().min(1), preferred_username: z.string().min(1).optional(), email: z.string().min(1).optional() })

/** Who a token belongs to. The id is the same for the member's site and for an agent's access. */
export interface Account {
  readonly id: string
  readonly name: string
}

export function accountOf(accessToken: string): Account {
  const { sub, preferred_username: name, email } = claimsSchema.parse(claimsOf(accessToken))
  return { id: sub, name: name ?? email ?? sub }
}

/** The same for a token that may not be readable, which names nobody. */
export function accountIn(token: string): Account | undefined {
  try {
    return accountOf(token)
  } catch {
    return undefined
  }
}

/** Prepares a sign-in in the browser. `again` lets the member choose another account than the browser remembers. */
export async function requestGrant(access: AgentAccess, { again, fetch }: { again: boolean, fetch: Fetch }): Promise<GrantRequest> {
  const metadata = await discover(access, fetch)
  const state = crypto.randomUUID()
  const { authorizationUrl, codeVerifier } = await startAuthorization(access.issuer, {
    metadata,
    clientInformation: { client_id: access.clientId },
    redirectUrl: access.callback,
    scope: SCOPE,
    state,
    skipOfflineAccessConsentPrompt: true,
  })
  if (again) authorizationUrl.searchParams.set("prompt", "login")
  return {
    url: authorizationUrl.href,
    state,
    async finish(answer) {
      const [code, issuer] = [answer.get("code"), answer.get("iss")]
      if (code === null) return undefined
      // Also refuses a code that another issuer sent.
      return toLiveGrant(await exchangeAuthorization(access.issuer, {
        metadata,
        clientInformation: { client_id: access.clientId },
        authorizationCode: code,
        ...(issuer !== null && { iss: issuer }),
        codeVerifier,
        redirectUri: access.callback,
        fetchFn: fetch,
      }))
    },
  }
}

/** Proves that a kept grant still counts. Nothing comes back when it expired or was taken away. */
export async function renewGrant(access: AgentAccess, grant: Grant, fetch: Fetch): Promise<LiveGrant | undefined> {
  const metadata = await discover(access, fetch)
  try {
    return toLiveGrant(await refreshAuthorization(access.issuer, {
      metadata,
      clientInformation: { client_id: access.clientId },
      refreshToken: grant.refreshToken,
      fetchFn: fetch,
    }))
  } catch (error) {
    if (error instanceof OAuthError && error.code === OAuthErrorCode.InvalidGrant) return undefined
    throw error
  }
}

async function discover(access: AgentAccess, fetch: Fetch): Promise<AuthorizationServerMetadata> {
  const metadata = await discoverAuthorizationServerMetadata(access.issuer, { fetchFn: fetch })
  if (!metadata) throw new Error("The product's sign-in service has no description")
  return metadata
}

function toLiveGrant(tokens: OAuthTokens): LiveGrant {
  return {
    grant: grantSchema.parse({ refreshToken: tokens.refresh_token, account: accountOf(tokens.access_token).name }),
    accessToken: tokens.access_token,
    // A token without a lifetime is good for the next request only.
    expiresIn: tokens.expires_in ?? 0,
  }
}

/** The token came straight from its issuer over TLS, and only the account is read from it. */
function claimsOf(token: string): unknown {
  const payload = token.split(".")[1] ?? ""
  const binary = atob(payload.replaceAll("-", "+").replaceAll("_", "/"))
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, character => character.charCodeAt(0))))
}
