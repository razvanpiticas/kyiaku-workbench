import type { Duplex } from "node:stream"

import { ProtocolError, ProtocolErrorCode, Server, type CallToolResult, type ReadResourceResult, type ServerCapabilities, type Tool } from "@modelcontextprotocol/server"
import type { Failure } from "@workbench/contracts"

import type { AccountNews } from "../application/account-news.ts"
import type { Fields, Offer, ProductTools, SignedIn } from "../application/product-tools.ts"
import { Desk } from "./desk.ts"

interface ProductDeskDependencies {
  readonly version: string
  readonly tools: ProductTools
  readonly news: AccountNews
  readonly failed: (error: unknown) => void
}

/**
 * Both agents give a tool server 30 seconds to start and list its tools. Codex never asks for the list again, so it waits
 * as long as that allows. Claude Code hears of a list that comes even later.
 */
const START_MS = 5000
const LIST_MS = 20_000

/**
 * One product's own tool server, as an agent has it outside Workbench: the same names, descriptions, answers and
 * resources. Only the sign-in differs. It is the one on the product's tab, whichever account that is at each call.
 */
export class ProductDesk {
  readonly #deps: ProductDeskDependencies
  readonly #desk: Desk
  readonly #unwatch: () => void

  constructor(deps: ProductDeskDependencies) {
    this.#deps = deps
    this.#desk = new Desk(() => this.#createServer(), deps.failed)
    this.#unwatch = deps.tools.watch(() => this.#desk.toolsChanged())
  }

  serve(caller: Duplex): void {
    this.#desk.serve(caller)
  }

  close(): Promise<void> {
    this.#unwatch()
    this.#desk.close()
    return Promise.resolve()
  }

  async #createServer(): Promise<Server> {
    const { version, tools, news } = this.#deps
    const offer = await tools.offer(AbortSignal.timeout(START_MS))
    if (tools.account) news.begin(tools.label, tools.account)
    const server = new Server(
      { name: tools.label, title: `${tools.label} in Workbench`, version },
      { capabilities: capabilitiesOf(offer), instructions: instructionsFor(tools.label, offer) },
    )
    // The product checks the arguments and says what is wrong with them, so nothing here looks into them.
    server.setRequestHandler("tools/list", async (_request, { mcpReq: { signal } }) => {
      const known = await tools.offer(AbortSignal.any([signal, AbortSignal.timeout(LIST_MS)]))
      return { tools: [...known?.tools ?? []] as Tool[] }
    })
    server.setRequestHandler("tools/call", async ({ params: { name, arguments: args = {} } }, { mcpReq: { signal } }) => {
      const answer = await tools.call(name, args, signal)
      return answer.ok ? this.#withNews(answer.value.account, answer.value.value as CallToolResult) : refused(answer.error)
    })
    server.setRequestHandler("resources/list", ({ params }, { mcpReq: { signal } }) => this.#listed("resources/list", params, signal, { resources: [] }))
    server.setRequestHandler("resources/templates/list", ({ params }, { mcpReq: { signal } }) =>
      this.#listed("resources/templates/list", params, signal, { resourceTemplates: [] }))
    server.setRequestHandler("resources/read", async ({ params }, { mcpReq: { signal } }) => {
      const answer = await tools.request("resources/read", params, signal)
      if (answer.ok) return answer.value.value as ReadResourceResult
      throw new ProtocolError(ProtocolErrorCode.InternalError, answer.error.reason)
    })
    return server
  }

  /** An agent asks for these lists at its start. Without an account they are empty. */
  async #listed<Answer>(method: string, params: Fields | undefined, signal: AbortSignal, empty: Answer): Promise<Answer> {
    const answer = await this.#deps.tools.request(method, params ?? {}, signal)
    return answer.ok ? answer.value.value as Answer : empty
  }

  /**
   * The model of both agents sees `structuredContent` alone when there is one, so the news goes into both. The product's
   * own fields stay as they are.
   */
  #withNews(account: SignedIn, result: CallToolResult): CallToolResult {
    const { tools, news } = this.#deps
    const now = tools.account
    const notice = news.of(tools.label, account)
      ?? (now && now.id !== account.id ? `The member switched to ${now.name} while this ran. This answer is still from ${account.name}.` : undefined)
    if (notice === undefined) return result
    const { structuredContent } = result
    const isObject = typeof structuredContent === "object" && structuredContent !== null && !Array.isArray(structuredContent)
    return {
      ...result,
      content: [{ type: "text", text: notice }, ...result.content],
      ...(isObject && { structuredContent: { workbenchNotice: notice, ...structuredContent } }),
    }
  }
}

/** The product's own, and that its list can change here, with the account. Log messages of the product stay out. */
function capabilitiesOf(offer: Offer | undefined): ServerCapabilities {
  const { resources = {}, extensions } = (offer?.capabilities ?? {}) as ServerCapabilities
  return { tools: { listChanged: true }, resources, ...(extensions && { extensions }) }
}

function instructionsFor(label: string, offer: Offer | undefined): string {
  return [
    `These tools act as the account that is signed in on the ${label} tab of Workbench. Nothing here signs in by itself.`,
    ...offer ? [offer.instructions ?? ""] : [`Nobody is signed in to ${label} yet, so it offers no tools. They appear once the member signed in there. If they don't, the member has to start you again.`],
  ].join("\n")
}

function refused({ reason }: Failure): CallToolResult {
  return { content: [{ type: "text", text: reason }], isError: true }
}
