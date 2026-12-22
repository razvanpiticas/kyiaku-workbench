import { offline } from "./failure.ts"
import type { ProductServer } from "./host.ts"
import type { Command } from "./process.ts"

export const TREG_ORIGIN = "https://treg.to"
export const TREG_URL = `${TREG_ORIGIN}/mcp/`
/** The name both agents keep the server under. */
export const TREG_SERVER = "treg"
/** The servers that take the member's balance. Work without anybody there uses one only when it was told to by name. */
export const PAID_SERVERS: readonly ProductServer[] = [{ id: TREG_SERVER, origin: TREG_ORIGIN }]
/** Search and prices, balance and own tools. The third scope Treg has, treg:call, spends the balance. */
export const TREG_SCOPES: readonly string[] = ["treg:catalog", "treg:read"]

export interface TregState {
  /** Where the agent has a server with this name: nowhere, in this profile, elsewhere, or for another address. */
  readonly entry: "none" | "profile" | "elsewhere" | "other"
  /** "connected" means that Treg accepted the connection just now. A server that is off stays in the agent's settings, but the agent doesn't use it. */
  readonly status: "connected" | "signedOut" | "off"
  /** What the connection may do. Without one, what Connect would ask for, unless a saved key is in the way. */
  readonly access: "limited" | "key" | "unknown"
}

export interface TregSignIn {
  /** Where the agent has the server already, without a connection that works. */
  readonly entry: TregState["entry"]
  readonly signal: AbortSignal
  openExternal(url: string): Promise<void>
  runInTerminal(command: Command): Promise<void>
}

/** One agent's own record of the hosted Treg server. Its tokens stay with the agent. */
export interface TregLink {
  /** Reaches Treg with a saved connection, because the agent keeps one that Treg took back. Calls no tool. */
  read(signal: AbortSignal): Promise<TregState>
  /** Adds the server with the two free permissions and always lets the agent ask for them. */
  connect(signIn: TregSignIn): Promise<void>
  /** Leaves nothing of an unfinished connection that the agent could use. */
  undo(before: TregState, signal: AbortSignal): Promise<void>
  /** Takes back this profile's permission. */
  signOut(signal: AbortSignal): Promise<void>
  /** Removes the server from the profile. */
  forget(signal: AbortSignal): Promise<void>
}

export function sameScopes(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && right.every(scope => left.includes(scope))
}

export function isTregUrl(url: string | null | undefined): boolean {
  return url === TREG_URL || `${url}/` === TREG_URL
}

export const unreachable = () => offline("The agent couldn't reach Treg.")
