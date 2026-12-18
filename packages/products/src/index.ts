import { benevox } from "./benevox/descriptor.ts"
import type { ProductDescriptor } from "./descriptor.ts"
import { fuseki } from "./fuseki/descriptor.ts"
import { mentat } from "./mentat/descriptor.ts"

export { isSignIn, mayOpen, type ProductDescriptor } from "./descriptor.ts"

/** Registered products in tab order. */
export const PRODUCTS: readonly ProductDescriptor[] = [mentat, fuseki, benevox]
