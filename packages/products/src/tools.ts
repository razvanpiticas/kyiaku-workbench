import { Client, ProtocolError, SdkHttpError, StreamableHTTPClientTransport, type Tool } from "@modelcontextprotocol/client"
import { z } from "zod"

import type { Fetch } from "./grant.ts"

export interface ToolOptions {
  readonly accessToken: string
  /** Workbench's own version, which the product sees in its log. */
  readonly version: string
  readonly fetch: Fetch
  readonly signal: AbortSignal
}

/** Calls one tool and gives back its structured answer. It rejects when the product refuses the call. */
export type CallTool = (name: string, args?: Readonly<Record<string, unknown>>) => Promise<unknown>

export interface OpenTools {
  readonly call: CallTool
  /** Every tool this account is offered. */
  list(): Promise<Tool[]>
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

const refusalSchema = z.object({ code: z.string() })

const FORBIDDEN_STATUS = 403
const FORBIDDEN = "FORBIDDEN"
/** The servers refuse a tool without permission before it runs, with this message and no code of its own. */
const FORBIDDEN_TOOL = /^(MCP error -?\d+: )?access forbidden/i

class Forbidden extends Error {}

/** Fuseki answers the second one when nothing it may show has that code. A read of one record contradicts nothing else. */
const MISSING = new Set(["NOT_FOUND", "CONFLICT"])

/** Waits for the read of one record. Nothing comes back when the product has none under that id. */
export async function unlessMissing(read: Promise<unknown>): Promise<unknown> {
  try {
    return await read
  } catch (error) {
    if (error instanceof ToolRefusal && MISSING.has(error.code)) return undefined
    throw error
  }
}

/** Uses a product's tools with an agent's own access. Denied means that the product itself refused it. */
export async function withTools<T>(
  endpoint: string, { accessToken, version, fetch, signal }: ToolOptions, work: (tools: OpenTools) => Promise<T>,
): Promise<T | "denied"> {
  const client = new Client({ name: "workbench", version }, { versionNegotiation: { mode: "auto" } })
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    authProvider: { token: () => Promise.resolve(accessToken) },
    fetch,
  })
  try {
    await client.connect(transport, { signal })
    return await work({
      call: async (name, args = {}) => {
        const answer = await client.callTool({ name, arguments: { ...args } }, { signal })
        if (answer.isError !== true) return answer.structuredContent
        const { code } = refusalSchema.parse(answer.structuredContent)
        throw code === FORBIDDEN ? new Forbidden() : new ToolRefusal(name, code, answer.structuredContent)
      },
      list: async () => {
        const tools: Tool[] = []
        let cursor: string | undefined
        do {
          const page = await client.listTools({ ...(cursor !== undefined && { cursor }) }, { signal })
          tools.push(...page.tools)
          cursor = page.nextCursor
        } while (cursor !== undefined)
        return tools
      },
    })
  } catch (error) {
    if (isForbidden(error)) return "denied"
    throw error
  } finally {
    await client.close()
  }
}

/** The product itself refused this account. */
export function isForbidden(error: unknown): boolean {
  if (error instanceof SdkHttpError) return error.status === FORBIDDEN_STATUS
  return error instanceof Forbidden || (error instanceof ProtocolError && FORBIDDEN_TOOL.test(error.message))
}
