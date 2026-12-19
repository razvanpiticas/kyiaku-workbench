import type { ProductRoutine } from "./routines.ts"
import type { CallTool } from "./tools.ts"

/** How an agent gets its own access to a product's tools, apart from the member's website sign-in. */
export interface AgentAccess {
  readonly endpoint: string
  readonly issuer: string
  /** Public client the product registered. Its realm refuses any other. */
  readonly clientId: string
  /** The exact address the realm accepts. Its port is fixed. */
  readonly callback: string
  /** A free read that proves access to the member's data. */
  readonly read: { readonly name: string, readonly arguments: Readonly<Record<string, unknown>> }
  /** Collects the routines of every project the account can see, with free reads alone. */
  readonly routines: (call: CallTool) => Promise<ProductRoutine[]>
}
