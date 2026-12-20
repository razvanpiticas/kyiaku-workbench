import type { Result } from "@workbench/contracts"

export type Fields = Readonly<Record<string, unknown>>

/** Who is signed in to a product, by the product's own id and name of the account. */
export interface SignedIn {
  readonly id: string
  readonly name: string
}

export interface ProductAnswer {
  /** The account that the product answered. */
  readonly account: SignedIn
  readonly value: unknown
}

/** What a product offers the account that is signed in on its site. */
export interface Offer {
  readonly instructions?: string | undefined
  readonly capabilities: Fields
  readonly tools: readonly Fields[]
}

/** One product's tools, used as that account. */
export interface ProductTools {
  readonly label: string
  readonly account: SignedIn | undefined
  /** Nothing comes back while the product's tools aren't known. */
  offer(signal: AbortSignal): Promise<Offer | undefined>
  /** Passes a request on and gives back the product's result as it is. */
  request(method: string, params: Fields, signal: AbortSignal): Promise<Result<ProductAnswer>>
  /** Uses a tool, and reports a change of a record to Workbench before it answers. */
  call(name: string, args: Fields, signal: AbortSignal): Promise<Result<ProductAnswer>>
  /** Reports that the offer changed, until the returned function runs. */
  watch(watcher: () => void): () => void
}
