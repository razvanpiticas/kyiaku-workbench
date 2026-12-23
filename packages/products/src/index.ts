import { benevox } from "./benevox/descriptor.ts"
import type { ProductDescriptor } from "./descriptor.ts"
import { fuseki } from "./fuseki/descriptor.ts"
import { mentat } from "./mentat/descriptor.ts"

export { readToken, type Account } from "./account.ts"
export { isSignIn, landingOf, mayOpen, providerOf, type PluginEntryNames, type ProductDescriptor, type RoutineRunnerAddress } from "./descriptor.ts"
export { recordPage, type ChosenService, type FullAddress, type ProductRecord, type RecordFocus, type SavedRecord } from "./focus.ts"
export { isChange, isSigningIn, MEMBER_ONLY, memberOnly, type MemberOnly, type SiteRequest } from "./member-only.ts"
export type { ProductProject, ProductReads } from "./reads.ts"
export {
  contactAnswerSchema, endedStartSchema, readOnlySchema, refusalSchema, RUNNER_CONTRACT, runnerContractSchema, runnerListSchema, runnerRoutineSchema, startedSchema,
  type Claim, type Contact, type ContactAnswer, type EndedStart, type EndStart, type RefusalReason, type RunnerList, type RunnerRoutine, type SetRunner, type Started,
} from "./routine-runner.ts"
export { agentPage, isOpenToAgents } from "./site-agent.ts"
export {
  catalogueSchema, ConnectionLost, Forbidden, ServerError, SignInRefused, ToolRefusal, ToolServer,
  type CallTool, type Catalogue, type Fetch, type ProductTool,
} from "./tool-server.ts"

/** Registered products in tab order. */
export const PRODUCTS: readonly ProductDescriptor[] = [mentat, fuseki, benevox]
