import {
  ROW_STATUS, SETUP_ACTION, TOOL_LABEL,
  type Failure, type Profile, type Result, type Row, type SetupAction, type SetupRequest, type Tool,
} from "@workbench/contracts"
import { checkAgentAccess, requestGrant, type AgentAccess, type Fetch, type LiveGrant } from "@workbench/products"

import { PROBE_TIMEOUT_MS, type SetupTool } from "../../application/setup.ts"
import { PortInUse, SignInOpen, type BrowserSignIn } from "./browser-answer.ts"
import { accessDenied, Link } from "./link.ts"
import { VaultClosed, type VaultState } from "./grant-store.ts"
import type { LiveGrants } from "./live-grants.ts"

const UNPROTECTED: Readonly<Record<Exclude<VaultState, "ready">, string>> = {
  missing: "This computer has no keyring to protect the access. Set one up, then try again.",
  locked: "The keyring of this computer is locked or doesn't answer, so it can't protect the access. Unlock it, then start Workbench again.",
}

interface AccessDependencies {
  readonly grants: LiveGrants
  readonly browser: BrowserSignIn
  readonly fetch: Fetch
  /** Opens a page in the member's own browser. */
  readonly openExternal: (url: string) => Promise<void>
  readonly version: string
}

/** One agent's own access to one product, given in the member's browser and checked with a free read. */
export class AccessTool implements SetupTool {
  readonly tool: Tool
  readonly supported: readonly SetupAction[] = [SETUP_ACTION.probe, SETUP_ACTION.connect, SETUP_ACTION.test, SETUP_ACTION.cancel]
  readonly #access: AgentAccess
  readonly #deps: AccessDependencies

  constructor(tool: Tool, access: AgentAccess, deps: AccessDependencies) {
    this.tool = tool
    this.#access = access
    this.#deps = deps
  }

  async run({ action, profile }: SetupRequest, signal: AbortSignal): Promise<Result<Row>> {
    const link = new Link(this.#deps.fetch, signal)
    try {
      switch (action) {
        case SETUP_ACTION.probe:
        case SETUP_ACTION.test:
          return await this.#test(profile, link)
        case SETUP_ACTION.connect:
          return await this.#connect(profile, link)
        default:
          throw new Error(`Access to ${this.tool} was asked to ${action}`)
      }
    } catch (error) {
      if (signal.aborted) throw error
      const failure = this.#expected(error, link)
      if (failure) return { ok: false, error: failure }
      throw error
    }
  }

  async #test(profile: Profile, link: Link): Promise<Result<Row>> {
    const live = await this.#deps.grants.renew({ profile, product: this.tool }, this.#access, link)
    return live ? this.#check(live, link) : { ok: true, value: { tool: this.tool, status: ROW_STATUS.disconnected, prerequisites: [] } }
  }

  async #connect(profile: Profile, link: Link): Promise<Result<Row>> {
    const { grants, browser, openExternal } = this.#deps
    const vault = await grants.vaultState()
    if (vault !== "ready") return refusal("unsupported", UNPROTECTED[vault], "retry")
    const pair = { profile, product: this.tool }
    const again = await grants.has(pair)
    const request = await requestGrant(this.#access, { again, fetch: link.fetch })
    const answer = await browser.wait(
      { callback: this.#access.callback, state: request.state }, () => openExternal(request.url), link.signal)
    const live = await request.finish(answer)
    if (!live) return refusal("denied", `${this.#label} gave no access. Nothing was connected.`, "retry")
    await grants.keep(pair, live.grant)
    // The member may take any time in the browser. The check has the same limit as any other.
    link.limit(PROBE_TIMEOUT_MS)
    return this.#check(live, link)
  }

  async #check({ grant, accessToken }: LiveGrant, link: Link): Promise<Result<Row>> {
    const verdict = await checkAgentAccess(this.#access, {
      accessToken, version: this.#deps.version, fetch: link.fetch, signal: link.signal,
    })
    if (verdict === "denied") return { ok: false, error: accessDenied(this.#label, grant.account) }
    return { ok: true, value: { tool: this.tool, status: ROW_STATUS.ready, accountLabel: grant.account, prerequisites: [] } }
  }

  #expected(error: unknown, link: Link): Failure | undefined {
    if (error instanceof SignInOpen) {
      return { code: "invalid", reason: "Finish or cancel the sign-in that is open in your browser first.", recovery: "retry" }
    }
    if (error instanceof PortInUse) {
      return { code: "invalid", reason: `Another program uses port ${error.port}, which this sign-in needs. Close it, then try again.`, recovery: "retry" }
    }
    if (error instanceof VaultClosed) return error.failure
    return link.failure(this.#label)
  }

  get #label(): string {
    return TOOL_LABEL[this.tool]
  }
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
