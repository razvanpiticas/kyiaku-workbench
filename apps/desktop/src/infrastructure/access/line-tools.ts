import type { Result } from "@workbench/contracts"
import { recordPage } from "@workbench/products"
import { z } from "zod"

import type { AgentCall, AnsweredCall } from "../../application/editor/agent-work.ts"
import type { Fields, Offer, ProductAnswer, ProductTools, SignedIn } from "../../application/product-tools.ts"
import type { SavedChange } from "../../application/reveal-change.ts"
import type { ProductLine, Visit } from "./product-line.ts"
import { projectOf } from "./product-source.ts"

interface LineToolsDependencies {
  readonly line: ProductLine
  /** The only account that these tools act as. Without one it is whichever the member has on the tab at each call. */
  readonly account?: string
  /** Hears of every change of a record that the product confirmed, once. */
  readonly saved: (change: SavedChange) => void
  /** Hears of every request that may change the product, before it is sent. */
  readonly changing: () => void
  /** Hears of every call that the product answered or refused. Missing where nobody goes by them. */
  readonly answered?: (call: AnsweredCall) => void
  /** Says why a call may not pass to the product. Missing where every call passes. */
  readonly refusal?: (call: AgentCall) => string | undefined
  readonly failed: (product: string, error: unknown) => void
}

const argumentsSchema = z.object({ request: z.record(z.string(), z.unknown()) })
const resultSchema = z.object({ isError: z.boolean().optional(), structuredContent: z.unknown().optional() })
/** What says that nobody knows whether a request arrived. */
const LOST: readonly string[] = ["offline", "timeout", "uncertain"]

/** One product's own tools for one session, as they are. */
export class LineTools implements ProductTools {
  readonly label: string
  readonly #deps: LineToolsDependencies

  constructor(deps: LineToolsDependencies) {
    this.label = deps.line.product.label
    this.#deps = deps
  }

  /** Tools for one account have nothing to tell about another one on the tab. */
  get account(): SignedIn | undefined {
    const { line: { account }, account: only } = this.#deps
    return only === undefined || account?.id === only ? account : undefined
  }

  offer(signal: AbortSignal): Promise<Offer | undefined> {
    return this.#deps.line.catalogue(signal, this.#deps.account)
  }

  request(method: string, params: Fields, signal: AbortSignal): Promise<Result<ProductAnswer>> {
    const { line, account: only } = this.#deps
    return line.visit(signal, async ({ account, server }, limit) => ({ account, value: await server.request(method, params, limit) }), only)
  }

  async call(name: string, args: Fields, signal: AbortSignal): Promise<Result<ProductAnswer>> {
    const { line, account: only } = this.#deps
    const reason = this.#deps.refusal?.({ tool: name, request: requestIn(args) })
    if (reason !== undefined) return { ok: false, error: { code: "denied", reason, recovery: "review" } }
    const reads = line.tool(name, only)?.annotations?.readOnlyHint === true
    let sent = false
    const answer = await line.visit(signal, async (visit, limit) => {
      sent = true
      if (!reads) this.#deps.changing()
      const value = await visit.server.request("tools/call", { name, arguments: args }, limit)
      this.#tellAnswered(name, args, value)
      if (!reads) await this.#report(visit, name, args, value)
      return { account: visit.account, value }
    }, only)
    // Nobody knows whether a change arrived when its answer didn't.
    if (!answer.ok && !reads && sent && LOST.includes(answer.error.code)) {
      return { ok: false, error: { code: "uncertain", reason: `${this.label} didn't confirm the change. Read the record before trying again.`, recovery: "review" } }
    }
    return answer
  }

  watch(watcher: () => void): () => void {
    return this.#deps.line.watch(watcher)
  }

  #tellAnswered(tool: string, args: Fields, value: unknown): void {
    const { isError = false, structuredContent } = resultSchema.safeParse(value).data ?? {}
    this.#deps.answered?.({ tool, request: requestIn(args), isRefused: isError, answer: structuredContent })
  }

  /** The change went through whether or not its record can be named, so the agent's answer stays the same. */
  async #report(visit: Visit, tool: string, args: Fields, value: unknown): Promise<void> {
    const { line, saved: onSaved, failed } = this.#deps
    const { product } = line
    const result = resultSchema.safeParse(value)
    const request = requestIn(args)
    const saved = result.success && result.data.isError !== true ? product.focus.saved?.({ tool, request, answer: result.data.structuredContent }) : undefined
    const record = saved && recordPage([product], saved.webUrl)
    if (!record) return
    const id = projectOf(line, tool, args)
    const project = id === undefined ? undefined : await line.projectName(visit, id).catch((error: unknown) => failed(product.id, error)) ?? id
    onSaved({ ...saved, webUrl: record.webUrl, ...(project !== undefined && { project }) })
  }
}

/** What an agent sends with a call. The product itself says what is wrong with it. */
function requestIn(args: Fields): Readonly<Record<string, unknown>> {
  return argumentsSchema.safeParse(args).data?.request ?? {}
}
