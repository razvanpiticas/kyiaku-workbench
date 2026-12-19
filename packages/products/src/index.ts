import { benevox } from "./benevox/descriptor.ts"
import type { ProductDescriptor } from "./descriptor.ts"
import { fuseki } from "./fuseki/descriptor.ts"
import { mentat } from "./mentat/descriptor.ts"

export type { AgentAccess } from "./access.ts"
export { checkAgentAccess } from "./check.ts"
export { isSignIn, landingOf, mayOpen, providerOf, type ProductDescriptor } from "./descriptor.ts"
export { nextTime } from "./next-time.ts"
export { readRoutines, type ProductRoutine } from "./routines.ts"
export { grantSchema, renewGrant, requestGrant, type Fetch, type Grant, type LiveGrant } from "./grant.ts"

/** Registered products in tab order. */
export const PRODUCTS: readonly ProductDescriptor[] = [mentat, fuseki, benevox]
