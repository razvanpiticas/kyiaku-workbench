import type { ProductRoutine } from "./routines.ts"
import type { CallTool } from "./tool-server.ts"

/** A project as its product addresses it. In Benevox it is a channel. */
export interface ProductProject {
  /** What a request names the project by. */
  readonly id: string
  readonly name: string
  /** Set when nobody works in it any more: archived, or killed in Mentat. */
  readonly closed?: true
}

/** What Workbench itself reads with a product's tools, and how their requests name a project. */
export interface ProductReads {
  /** Lists every project the account can see, closed ones too, with free reads alone. */
  readonly projects: (call: CallTool) => Promise<ProductProject[]>
  /** Collects the routines of every project the account can see, with free reads alone. Missing where Workbench shows none. */
  readonly routines?: (call: CallTool) => Promise<ProductRoutine[]>
  /** The field of a request that names its project. */
  readonly projectField: string
  /** Reads the project out of an address or code in the request when the field is missing. */
  readonly projectOf?: (request: Readonly<Record<string, unknown>>) => string | undefined
  /** Tools that take a project and then go by another id alone, so the project says nothing about their answer. */
  readonly ignoresProject?: readonly string[]
}
