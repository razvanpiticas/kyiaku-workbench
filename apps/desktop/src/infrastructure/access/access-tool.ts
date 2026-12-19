import {
  ROW_STATUS, SETUP_ACTION, TOOL_LABEL,
  type Failure, type Profile, type Result, type Row, type SetupAction, type SetupRequest, type Tool,
} from "@workbench/contracts"
import { checkAgentAccess, renewGrant, requestGrant, type AgentAccess, type Fetch, type LiveGrant } from "@workbench/products"

import { PROBE_TIMEOUT_MS, type SetupTool } from "../../application/setup.ts"
import { PortInUse, SignInOpen, type BrowserSignIn } from "./browser-answer.ts"
import type { GrantStore } from "./grant-store.ts"

interface AccessDependencies {
  readonly grants: GrantStore
  readonly browser: BrowserSignIn
  readonly fetch: Fetch
  /** Opens a page in the member's own browser. */
  readonly openExternal: (url: string) => Promise<void>
  readonly version: string
}

const SERVER_ERROR = 500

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
    const { grants } = this.#deps
    const kept = await grants.read(profile, this.tool)
    if (!kept) return this.#disconnected()
    const live = await renewGrant(this.#access, kept, link.fetch)
    if (!live) {
      await grants.remove(profile, this.tool)
      return this.#disconnected()
    }
    // The realm may hand out a new refresh token each time, which makes the old one worthless.
    if (live.grant.refreshToken !== kept.refreshToken) await grants.write(profile, this.tool, live.grant)
    return this.#check(live, link)
  }

  async #connect(profile: Profile, link: Link): Promise<Result<Row>> {
    const { grants, browser, openExternal } = this.#deps
    if (!await grants.available()) {
      return refusal("unsupported", "This computer has no keyring to protect the access. Set one up, then try again.", "retry")
    }
    const again = await grants.read(profile, this.tool) !== undefined
    const request = await requestGrant(this.#access, { again, fetch: link.fetch })
    const answer = await browser.wait(
      { callback: this.#access.callback, state: request.state }, () => openExternal(request.url), link.signal)
    const live = await request.finish(answer)
    if (!live) return refusal("denied", `${this.#label} gave no access. Nothing was connected.`, "retry")
    await grants.write(profile, this.tool, live.grant)
    // The member may take any time in the browser. The check has the same limit as any other.
    link.limit(PROBE_TIMEOUT_MS)
    return this.#check(live, link)
  }

  async #check({ grant, accessToken }: LiveGrant, link: Link): Promise<Result<Row>> {
    const verdict = await checkAgentAccess(this.#access, {
      accessToken, version: this.#deps.version, fetch: link.fetch, signal: link.signal,
    })
    if (verdict === "denied") {
      return refusal("denied", `${this.#label} doesn't let ${grant.account} use its tools through an agent.`, "connect")
    }
    return { ok: true, value: { tool: this.tool, status: ROW_STATUS.ready, accountLabel: grant.account, prerequisites: [] } }
  }

  #disconnected(): Result<Row> {
    return { ok: true, value: { tool: this.tool, status: ROW_STATUS.disconnected, prerequisites: [] } }
  }

  #expected(error: unknown, link: Link): Failure | undefined {
    if (error instanceof SignInOpen) {
      return { code: "invalid", reason: "Finish or cancel the sign-in that is open in your browser first.", recovery: "retry" }
    }
    if (error instanceof PortInUse) {
      return { code: "invalid", reason: `Another program uses port ${error.port}, which this sign-in needs. Close it, then try again.`, recovery: "retry" }
    }
    if (link.late) return { code: "timeout", reason: "Check timed out", recovery: "retry" }
    if (link.lost) return { code: "offline", reason: `Connection failed. ${this.#label} didn't answer.`, recovery: "retry" }
    return undefined
  }

  get #label(): string {
    return TOOL_LABEL[this.tool]
  }
}

/** The requests of one step. It remembers a lost connection, because the libraries report one in many ways. */
class Link {
  readonly #fetch: Fetch
  #signal: AbortSignal
  #deadline: AbortSignal | undefined
  #lost = false

  constructor(fetch: Fetch, signal: AbortSignal) {
    this.#fetch = fetch
    this.#signal = signal
  }

  get signal(): AbortSignal {
    return this.#signal
  }

  get late(): boolean {
    return this.#deadline?.aborted === true
  }

  get lost(): boolean {
    return this.#lost
  }

  /** Ends everything that follows after this time. */
  limit(milliseconds: number): void {
    this.#deadline = AbortSignal.timeout(milliseconds)
    this.#signal = AbortSignal.any([this.#signal, this.#deadline])
  }

  readonly fetch: Fetch = async (url, init) => {
    const signal = init?.signal ? AbortSignal.any([init.signal, this.#signal]) : this.#signal
    try {
      const response = await this.#fetch(url, { ...init, signal })
      if (response.status >= SERVER_ERROR) this.#lost = true
      return response
    } catch (error) {
      if (!signal.aborted) this.#lost = true
      throw error
    }
  }
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
