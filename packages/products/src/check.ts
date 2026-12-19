import { Client, ProtocolError, SdkHttpError, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { z } from "zod"

import type { AgentAccess } from "./access.ts"
import type { Fetch } from "./grant.ts"

interface CheckOptions {
  readonly accessToken: string
  /** Workbench's own version, which the product sees in its log. */
  readonly version: string
  readonly fetch: Fetch
  readonly signal: AbortSignal
}

/** Lists the tools this account may call and touches nothing else. Every product server has it. */
const SERVER_INFO = "server_info"

const serverInfoSchema = z.object({ tools: z.array(z.string()) })
const refusalSchema = z.object({ code: z.string() })

const FORBIDDEN_STATUS = 403
const FORBIDDEN = "FORBIDDEN"
/** The servers refuse a tool without permission before it runs, with this message and no code of its own. */
const FORBIDDEN_TOOL = /^(MCP error -?\d+: )?access forbidden/i

/** Reads once with the agent's own access. It calls no tool that writes or costs anything. */
export async function checkAgentAccess(access: AgentAccess, { accessToken, version, fetch, signal }: CheckOptions): Promise<"ready" | "denied"> {
  const client = new Client({ name: "workbench", version }, { versionNegotiation: { mode: "auto" } })
  const transport = new StreamableHTTPClientTransport(new URL(access.endpoint), {
    authProvider: { token: () => Promise.resolve(accessToken) },
    fetch,
  })
  try {
    await client.connect(transport, { signal })
    const info = await client.callTool({ name: SERVER_INFO, arguments: {} }, { signal })
    if (!serverInfoSchema.parse(info.structuredContent).tools.includes(access.read.name)) return "denied"
    const answer = await client.callTool({ name: access.read.name, arguments: { ...access.read.arguments } }, { signal })
    if (answer.isError !== true) return "ready"
    const { code } = refusalSchema.parse(answer.structuredContent)
    if (code === FORBIDDEN) return "denied"
    throw new Error(`${access.read.name} answered ${code}`)
  } catch (error) {
    if (isForbidden(error)) return "denied"
    throw error
  } finally {
    await client.close()
  }
}

function isForbidden(error: unknown): boolean {
  if (error instanceof SdkHttpError) return error.status === FORBIDDEN_STATUS
  return error instanceof ProtocolError && FORBIDDEN_TOOL.test(error.message)
}
