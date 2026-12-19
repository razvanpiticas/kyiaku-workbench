import { z } from "zod"

import type { AgentAccess } from "./access.ts"
import { withTools, type ToolOptions } from "./tools.ts"

/** Lists the tools this account may call and touches nothing else. Every product server has it. */
const SERVER_INFO = "server_info"

const serverInfoSchema = z.object({ tools: z.array(z.string()) })

/** Reads once with the agent's own access. It calls no tool that writes or costs anything. */
export function checkAgentAccess({ endpoint, read }: AgentAccess, options: ToolOptions): Promise<"ready" | "denied"> {
  return withTools(endpoint, options, async ({ call }) => {
    const { tools } = serverInfoSchema.parse(await call(SERVER_INFO))
    if (!tools.includes(read.name)) return "denied"
    await call(read.name, read.arguments)
    return "ready"
  })
}
