import { z } from "zod"

import type { AgentAccess, ProductProject } from "./access.ts"
import { mayUseTool, type AgentActions } from "./agent-actions.ts"
import type { Deletion } from "./deletion.ts"
import { ToolRefusal, withTools, type ToolOptions } from "./tools.ts"

/** A tool of a product that an agent may use. */
export interface ProductTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  /** False for a tool that changes something. */
  readonly reads: boolean
  /** Set for the tool that only asks the member for a delete. `callTool` never runs it. */
  readonly deletes?: true
}

export interface ToolAnswer {
  /** True when the product understood the call and said no, for example because a record is missing. */
  readonly refused: boolean
  readonly answer: unknown
}

/** A product that agents have tools for. */
export interface AgentProduct {
  readonly agentAccess: AgentAccess
  readonly agentActions: AgentActions
}

/** The tools this account may call and an agent may use. */
export function listTools({ agentAccess, agentActions }: AgentProduct, options: ToolOptions): Promise<ProductTool[] | "denied"> {
  return withTools(agentAccess.endpoint, options, async ({ list }) => {
    const tools = await list()
    // Every account that may use the product is offered this one.
    if (!tools.some(({ name }) => name === agentAccess.read.name)) return "denied"
    const { deletion } = agentActions
    return [
      ...tools
        .filter(({ name, annotations }) => mayUseTool(agentActions, name, annotations?.readOnlyHint === true))
        .map(({ name, description = "", inputSchema }) => ({ name, description, inputSchema, reads: agentActions.reads.includes(name) })),
      // Only an account that may delete is offered the product's own tool.
      ...deletion && tools.some(({ name }) => name === deletion.tool) ? [deletionTool(deletion)] : [],
    ]
  })
}

/** Calls a tool that `listTools` offered, and passes the product's own words on. */
export function callTool(
  { agentAccess, agentActions }: AgentProduct, { name, reads }: ProductTool, args: Readonly<Record<string, unknown>>, options: ToolOptions,
): Promise<ToolAnswer | "denied"> {
  if (!mayUseTool(agentActions, name, reads)) throw new Error(`${name} isn't for agents`)
  return withTools(agentAccess.endpoint, options, async ({ call }) => {
    try {
      return { refused: false, answer: await call(name, args) }
    } catch (error) {
      if (error instanceof ToolRefusal) return { refused: true, answer: error.answer }
      throw error
    }
  })
}

/** Every project the account can see, with free reads alone. */
export function readProjects({ endpoint, projects }: AgentAccess, options: ToolOptions): Promise<ProductProject[] | "denied"> {
  return withTools(endpoint, options, ({ call }) => projects(call))
}

function deletionTool({ tool, description, request }: Deletion): ProductTool {
  const inputSchema = z.toJSONSchema(z.object({ request }), { io: "input" })
  return { name: tool, description, inputSchema, reads: false, deletes: true }
}
