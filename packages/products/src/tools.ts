import { Client, ProtocolError, SdkHttpError, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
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

const refusalSchema = z.object({ code: z.string() })

const FORBIDDEN_STATUS = 403
const FORBIDDEN = "FORBIDDEN"
/** The servers refuse a tool without permission before it runs, with this message and no code of its own. */
const FORBIDDEN_TOOL = /^(MCP error -?\d+: )?access forbidden/i

class Forbidden extends Error {}

/** Uses a product's tools with an agent's own access. Denied means that the product itself refused it. */
export async function withTools<T>(endpoint: string, { accessToken, version, fetch, signal }: ToolOptions, work: (call: CallTool) => Promise<T>): Promise<T | "denied"> {
  const client = new Client({ name: "workbench", version }, { versionNegotiation: { mode: "auto" } })
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    authProvider: { token: () => Promise.resolve(accessToken) },
    fetch,
  })
  try {
    await client.connect(transport, { signal })
    return await work(async (name, args = {}) => {
      const answer = await client.callTool({ name, arguments: { ...args } }, { signal })
      if (answer.isError !== true) return answer.structuredContent
      const { code } = refusalSchema.parse(answer.structuredContent)
      throw code === FORBIDDEN ? new Forbidden() : new Error(`${name} answered ${code}`)
    })
  } catch (error) {
    if (isForbidden(error)) return "denied"
    throw error
  } finally {
    await client.close()
  }
}

function isForbidden(error: unknown): boolean {
  if (error instanceof SdkHttpError) return error.status === FORBIDDEN_STATUS
  return error instanceof Forbidden || (error instanceof ProtocolError && FORBIDDEN_TOOL.test(error.message))
}
