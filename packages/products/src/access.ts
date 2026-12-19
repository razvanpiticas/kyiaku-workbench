import type { ProductRoutine } from "./routines.ts"
import type { CallTool } from "./tools.ts"

/** A project as its product addresses it. */
export interface ProductProject {
  /** What a request names the project by. */
  readonly id: string
  readonly name: string
  /** Set when nobody works in it any more: archived, or killed in Mentat. */
  readonly closed?: true
}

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
  /** Lists every project the account can see, closed ones too, with free reads alone. */
  readonly projects: (call: CallTool) => Promise<ProductProject[]>
  /** The field of a request that names its project. */
  readonly projectField: string
  /** Reads the project out of an address or code in the request when the field is missing. */
  readonly projectOf?: (request: Readonly<Record<string, unknown>>) => string | undefined
  /** Tools that take a project and then go by another id alone, so the project says nothing about their answer. */
  readonly ignoresProject?: readonly string[]
}
