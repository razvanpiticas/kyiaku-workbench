import type { Failure, Profile, Result } from "@workbench/contracts"
import {
  accountIn, callTool, listTools, readProjects, recordPage,
  type AgentAccess, type DeletionTarget, type Fetch, type ProductDescriptor, type ProductProject, type ProductTool, type ToolAnswer,
} from "@workbench/products"
import { z } from "zod"

import type { ProductSource, SourceAnswer } from "../../application/compare.ts"
import { VaultClosed } from "./grant-store.ts"
import { Link, notConnected } from "./link.ts"
import type { LiveGrants } from "./live-grants.ts"

interface GrantedSourceDependencies {
  readonly product: ProductDescriptor & { readonly agentAccess: AgentAccess }
  /** The agent whose access is used. */
  readonly profile: Profile
  readonly grants: LiveGrants
  readonly fetch: Fetch
  readonly version: string
  /** The product answered the agent under this account. */
  readonly used: (account: string) => void
  readonly failed: (product: string, error: unknown) => void
  /** Asks the member for the one delete an agent may ask for, and answers once the member decided. */
  readonly remove: (target: DeletionTarget, signal: AbortSignal) => Promise<Result<ToolAnswer>>
}

type Request = Readonly<Record<string, unknown>>
interface Call { readonly accessToken: string, readonly version: string, readonly fetch: Fetch, readonly signal: AbortSignal }

const CALL_TIMEOUT_MS = 60_000

const argumentsSchema = z.object({ request: z.record(z.string(), z.unknown()) })
/** Every product tool with arguments takes them in one object. */
const requestFieldsSchema = z.object({
  properties: z.object({ request: z.object({ properties: z.record(z.string(), z.unknown()) }) }),
})

/** One product's tools, used with the access the member gave this agent. Workbench holds the token, never the agent. */
export class GrantedSource implements ProductSource {
  readonly product: string
  readonly label: string
  readonly #access: AgentAccess
  readonly #deps: GrantedSourceDependencies
  #tools: ReadonlyMap<string, ProductTool> | undefined
  #projects: readonly ProductProject[] | undefined

  constructor(deps: GrantedSourceDependencies) {
    this.product = deps.product.id
    this.label = deps.product.label
    this.#access = deps.product.agentAccess
    this.#deps = deps
  }

  /** What was read under an earlier access says nothing about the present one. */
  forget(): void {
    this.#tools = undefined
    this.#projects = undefined
  }

  async tools(signal: AbortSignal): Promise<Result<readonly ProductTool[]>> {
    const tools = await this.use(signal, options => listTools(this.#deps.product, options))
    if (tools.ok) this.#tools = new Map(tools.value.map(tool => [tool.name, tool]))
    return tools
  }

  async projects(signal: AbortSignal): Promise<Result<readonly ProductProject[]>> {
    const projects = await this.use(signal, options => readProjects(this.#access, options))
    if (projects.ok) this.#projects = projects.value
    return projects
  }

  /** Reads the list again for a project that isn't in the last one, because it may be new. */
  async projectName(id: string, signal: AbortSignal): Promise<string | undefined> {
    const find = () => this.#projects?.find(project => project.id.toLowerCase() === id.toLowerCase())?.name
    const known = find()
    if (known !== undefined) return known
    await this.projects(signal)
    return find()
  }

  projectOf(name: string, args: Request): string | undefined {
    if (this.#access.ignoresProject?.includes(name)) return undefined
    const parsed = argumentsSchema.safeParse(args)
    if (!parsed.success) return undefined
    const tool = this.#tools?.get(name)
    const fields = tool && fieldsOf(tool)
    // The product ignores a field its tool doesn't have, so such a field says nothing about the answer. A tool that
    // isn't known gives no answer, and its request stands as it was made.
    const request = tool ? Object.fromEntries(Object.entries(parsed.data.request).filter(([field]) => fields?.has(field))) : parsed.data.request
    const named = request[this.#access.projectField]
    // The record itself decides when a request names both.
    return this.#access.projectOf?.(request) ?? (typeof named === "string" ? named : undefined)
  }

  argumentsFor(tool: ProductTool, { id }: ProductProject, request: Request): Request {
    const { projectField } = this.#access
    const fields = fieldsOf(tool)
    if (!fields) return {}
    return { request: { ...(fields.has(projectField) && { [projectField]: id }), ...request } }
  }

  async call(name: string, args: Request, signal: AbortSignal): Promise<Result<SourceAnswer>> {
    if (!this.#tools) {
      const tools = await this.tools(signal)
      if (!tools.ok) return tools
    }
    const tool = this.#tools?.get(name)
    if (!tool) {
      return refusal("unsupported", `An agent can't use ${name} of ${this.label} here. The member has to do that in ${this.label}.`, "instructions")
    }
    if (tool.deletes) return this.#remove(args, signal)
    const answer = await this.use(signal, options => callTool(this.#deps.product, tool, args, options))
    // Nobody knows whether a change arrived when its answer didn't.
    if (!answer.ok && !tool.reads && ["offline", "timeout", "uncertain"].includes(answer.error.code)) {
      return refusal("uncertain", `${this.label} didn't confirm the change. Read the record before trying again.`, "review")
    }
    return answer.ok && !tool.reads && !answer.value.refused ? { ok: true, value: this.#withRecord(name, args, answer.value) } : answer
  }

  /** The change went through whether or not its record can be named, so the agent's answer stays the same. */
  #withRecord(tool: string, args: Request, value: ToolAnswer): SourceAnswer {
    const { product } = this.#deps
    const request = argumentsSchema.safeParse(args).data?.request ?? {}
    const saved = product.focus.saved?.({ tool, request, answer: value.answer })
    const record = saved && recordPage([product], saved.webUrl)
    if (record) return { ...value, saved: { ...saved, webUrl: record.webUrl } }
    this.#deps.failed(this.product, new Error(`${tool} answered without a record`))
    return value
  }

  async #remove(args: Request, signal: AbortSignal): Promise<Result<ToolAnswer>> {
    const { remove, product: { agentActions: { deletion } } } = this.#deps
    if (!deletion) throw new Error(`${this.label} offers a delete it doesn't know`)
    const request = z.strictObject({ request: deletion.request }).safeParse(args)
    return request.success ? remove(request.data.request, signal) : refusal("invalid", z.prettifyError(request.error), "review")
  }

  /**
   * Works with the access of this agent alone. Denied means that the product itself said so, invalid that there is no
   * access, and unsupported that the keyring keeps it from being read. The way on from the first two is to connect.
   */
  async use<T>(signal: AbortSignal, work: (call: Call) => Promise<T | "denied">): Promise<Result<T>> {
    const { grants, profile, version } = this.#deps
    const link = new Link(this.#deps.fetch, signal)
    link.limit(CALL_TIMEOUT_MS)
    try {
      const accessToken = await grants.token({ profile, product: this.product }, this.#access, link)
      if (accessToken === undefined) return { ok: false, error: notConnected(this.label, profile.agent) }
      const answer = await work({ accessToken, version, fetch: link.fetch, signal: link.signal })
      if (answer === "denied") return this.#denied()
      const account = accountIn(accessToken)
      if (account) this.#deps.used(account.id)
      return { ok: true, value: answer }
    } catch (error) {
      if (error instanceof VaultClosed) return { ok: false, error: error.failure }
      const expected = link.failure(this.label)
      if (expected) return { ok: false, error: expected }
      if (!signal.aborted) this.#deps.failed(this.product, error)
      return refusal("uncertain", `${this.label} couldn't be asked.`, "retry")
    }
  }

  #denied(): { ok: false, error: Failure } {
    return refusal("denied", `This agent has no access to ${this.label}.`, "connect")
  }
}

/** The names a tool's request can have. Nothing comes back for a tool that takes no request. */
function fieldsOf({ inputSchema }: ProductTool): ReadonlySet<string> | undefined {
  const parsed = requestFieldsSchema.safeParse(inputSchema)
  return parsed.success ? new Set(Object.keys(parsed.data.properties.request.properties)) : undefined
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
