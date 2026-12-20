import { z } from "zod"

export type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>

/** A tool exactly as its product describes it. Only these fields matter here, and the others stay as they are. */
const toolSchema = z.looseObject({
  name: z.string().min(1),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: z.looseObject({ readOnlyHint: z.boolean().optional(), destructiveHint: z.boolean().optional() }).optional(),
})
export type ProductTool = z.infer<typeof toolSchema>

/** What one product offers one account. */
export const catalogueSchema = z.object({
  /** The product's own words for an agent about its tools. */
  instructions: z.string().optional(),
  capabilities: z.record(z.string(), z.unknown()),
  tools: z.array(toolSchema),
})
export type Catalogue = z.infer<typeof catalogueSchema>

interface ToolServerDependencies {
  readonly endpoint: string
  /** Workbench's own version, which the product sees in its log. */
  readonly version: string
  readonly fetch: Fetch
  /** Asked before every request. A request isn't sent when this rejects. */
  readonly token: () => Promise<string>
  /** The product didn't accept this token. */
  readonly refused: (token: string) => void
}

/** Calls one tool and gives back its structured answer. It rejects when the product refuses the call. */
export type CallTool = (name: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown>

/** The connection ended, or the product's server failed, before its answer was there. Nobody knows whether the request took effect. */
export class ConnectionLost extends Error {}

/** The product doesn't let this account use its tools. */
export class Forbidden extends Error {}

/** The product doesn't accept a token that its own site just gave out. */
export class SignInRefused extends Error {}

/** The product's server answered with an error of the protocol, such as an unknown tool. */
export class ServerError extends Error {
  readonly code: number
  readonly data: unknown

  constructor({ code, message, data }: z.infer<typeof errorSchema>) {
    super(message)
    this.code = code
    this.data = data
  }
}

/** The product understood the call and said no, with its own explanation. */
export class ToolRefusal extends Error {
  readonly code: string
  readonly answer: unknown

  constructor(tool: string, code: string, answer: unknown) {
    super(`${tool} answered ${code}`)
    this.code = code
    this.answer = answer
  }
}

/** The newest version of the protocol in which an answer is always an object, which every agent understands. */
const PROTOCOL = "2025-06-18"
const UNAUTHORIZED = 401
const FORBIDDEN_STATUS = 403
const FORBIDDEN = "FORBIDDEN"
/** The servers refuse a tool without permission before it runs, with this message and no code of its own. */
const FORBIDDEN_TOOL = /^access forbidden/i

const errorSchema = z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() })
const messageSchema = z.object({ id: z.unknown().optional(), result: z.unknown().optional(), error: errorSchema.optional() })
const aboutSchema = z.object({ instructions: z.string().optional(), capabilities: z.record(z.string(), z.unknown()) })
const pageSchema = z.object({ tools: z.array(toolSchema), nextCursor: z.string().optional() })
const answerSchema = z.object({ isError: z.boolean().optional(), structuredContent: z.unknown().optional() })
const refusalSchema = z.object({ code: z.string() })

/**
 * One product's tool server. The three products keep no session there, so every request stands alone and carries the
 * token of its moment. Nothing is ever sent twice, except a request that the product turned away with its token.
 */
export class ToolServer {
  readonly #deps: ToolServerDependencies
  #lastId = 0

  constructor(deps: ToolServerDependencies) {
    this.#deps = deps
  }

  /** Passes one request on and gives back the product's result as it is. */
  async request(method: string, params: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<unknown> {
    const { token, refused } = this.#deps
    const first = await token()
    const answer = await this.#send(method, params, first, signal)
    if (answer !== UNAUTHORIZED) return answer.result
    refused(first)
    const second = await this.#send(method, params, await token(), signal)
    if (second === UNAUTHORIZED) throw new SignInRefused(`${method} was answered ${UNAUTHORIZED}`)
    return second.result
  }

  /** Everything the product offers this account. */
  async catalogue(signal: AbortSignal): Promise<Catalogue> {
    const about = this.request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "workbench", version: this.#deps.version } }, signal)
    const [{ instructions, capabilities }, tools] = await Promise.all([about.then(answer => aboutSchema.parse(answer)), this.#tools(signal)])
    return { ...(instructions !== undefined && { instructions }), capabilities, tools }
  }

  /** For what Workbench itself reads. */
  caller(signal: AbortSignal): CallTool {
    return async (name, args = {}) => {
      const { isError, structuredContent } = answerSchema.parse(await this.request("tools/call", { name, arguments: args }, signal))
      if (isError !== true) return structuredContent
      const { code } = refusalSchema.parse(structuredContent)
      throw code === FORBIDDEN ? new Forbidden(name) : new ToolRefusal(name, code, structuredContent)
    }
  }

  async #tools(signal: AbortSignal): Promise<ProductTool[]> {
    const tools: ProductTool[] = []
    let cursor: string | undefined
    do {
      const page = pageSchema.parse(await this.request("tools/list", { ...(cursor !== undefined && { cursor }) }, signal))
      tools.push(...page.tools)
      cursor = page.nextCursor
    } while (cursor !== undefined)
    return tools
  }

  async #send(method: string, params: Readonly<Record<string, unknown>>, token: string, signal: AbortSignal): Promise<typeof UNAUTHORIZED | { readonly result: unknown }> {
    const { endpoint, fetch } = this.#deps
    const id = this.#lastId += 1
    try {
      const response = await fetch(endpoint, {
        method: "POST", signal,
        headers: {
          "authorization": `Bearer ${token}`, "content-type": "application/json", "accept": "application/json, text/event-stream", "mcp-protocol-version": PROTOCOL,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      })
      if (response.status === UNAUTHORIZED) return UNAUTHORIZED
      if (response.status === FORBIDDEN_STATUS) throw new Forbidden(method)
      if (!response.ok) throw new ConnectionLost(`${method} was answered ${response.status}`)
      const { result, error } = await answerTo(id, response)
      if (!error) return { result }
      throw FORBIDDEN_TOOL.test(error.message) ? new Forbidden(error.message) : new ServerError(error)
    } catch (error) {
      if (signal.aborted || error instanceof Forbidden || error instanceof ServerError || error instanceof ConnectionLost) throw error
      throw new ConnectionLost(`${method} got no answer`, { cause: error })
    }
  }
}

/** The answer to one request, alone or in a stream that also tells of the progress. */
async function answerTo(id: number, response: Response): Promise<z.infer<typeof messageSchema>> {
  if (!response.headers.get("content-type")?.startsWith("text/event-stream")) return messageSchema.parse(await response.json())
  if (response.body) {
    for await (const data of eventsOf(response.body)) {
      const message = messageSchema.safeParse(JSON.parse(data))
      if (message.success && message.data.id === id) return message.data
    }
  }
  throw new ConnectionLost("The stream ended without an answer")
}

/** The data of every whole event. Whoever stops listening ends the stream. */
async function* eventsOf(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let lines: string[] = []
  let rest = ""
  const decoder = new TextDecoder()
  for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
    const parts = (rest + decoder.decode(bytes, { stream: true })).split("\n")
    rest = parts.pop() ?? ""
    for (const part of parts) {
      const line = part.endsWith("\r") ? part.slice(0, -1) : part
      if (line.startsWith("data:")) lines.push(line.slice(5))
      if (line !== "" || lines.length === 0) continue
      yield lines.join("\n")
      lines = []
    }
  }
}
