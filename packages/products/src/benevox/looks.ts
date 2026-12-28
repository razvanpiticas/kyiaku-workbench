import type { ProductDescriptor } from "../descriptor.ts"

/** Where the organisation's looks are: the page on which they are changed, and the address of one at the product's services. */
export interface LookAddresses {
  readonly page: string
  readonly service: (lookId: string) => string
}

export function looksAt({ origin, membership }: Pick<ProductDescriptor, "origin" | "membership">): LookAddresses {
  return { page: `${origin}/dashboard/editor/looks`, service: lookId => `${new URL(membership).origin}/studio/looks/${lookId}` }
}
