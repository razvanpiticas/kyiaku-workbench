import { benevox } from "./benevox/descriptor.ts"
import type { ProductDescriptor } from "./descriptor.ts"
import { fuseki } from "./fuseki/descriptor.ts"
import { mentat } from "./mentat/descriptor.ts"

export type { AgentAccess, ProductProject } from "./access.ts"
export { checkAgentAccess } from "./check.ts"
export { commitDeletion, concludeDeletion, reviewDeletion, type Commit } from "./commit.ts"
export { deletionIn, type DeletableRecord, type DeletionTarget } from "./deletion.ts"
export { isSignIn, landingOf, mayOpen, providerOf, type ProductDescriptor } from "./descriptor.ts"
export { recordPage, type ChosenService, type FullAddress, type ProductRecord, type RecordFocus, type SavedRecord } from "./focus.ts"
export { isOrdinaryChange, isSigningIn, maySend, mayUseTool, type AgentActions, type SiteRequest } from "./agent-actions.ts"
export { agentPage, isOpenToAgents } from "./site-agent.ts"
export { nextTime } from "./next-time.ts"
export { callTool, listTools, readProjects, type AgentProduct, type ProductTool, type ToolAnswer } from "./proxy.ts"
export { readRoutines, type ProductRoutine } from "./routines.ts"
export { accountIn, accountOf, grantSchema, renewGrant, requestGrant, type Account, type Fetch, type Grant, type LiveGrant } from "./grant.ts"

/** Registered products in tab order. */
export const PRODUCTS: readonly ProductDescriptor[] = [mentat, fuseki, benevox]
