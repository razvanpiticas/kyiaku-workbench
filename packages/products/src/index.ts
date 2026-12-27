import { benevox, benevoxAt } from "./benevox/descriptor.ts"
import { LOCAL_BENEVOX } from "./benevox/local.ts"
import type { ProductDescriptor } from "./descriptor.ts"
import { fuseki } from "./fuseki/descriptor.ts"
import { mentat } from "./mentat/descriptor.ts"

export { readToken, type Account } from "./account.ts"
export { isSignIn, landingOf, mayOpen, providerOf, type PluginEntryNames, type ProductDescriptor, type RoutineRunnerAddress, type VideoEditing } from "./descriptor.ts"
export { canStayAt, recordPage, type ChosenService, type FullAddress, type ProductRecord, type RecordFocus, type SavedRecord } from "./focus.ts"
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

/**
 * Registered products in tab order. `pnpm dev` names the local Benevox when it runs on this computer. A released build has the
 * reading of the variable, and with it the local addresses, cut out.
 */
export const PRODUCTS: readonly ProductDescriptor[] = [mentat, fuseki, process.env["WORKBENCH_DEV_BENEVOX"] === undefined ? benevox : benevoxAt(LOCAL_BENEVOX)]
