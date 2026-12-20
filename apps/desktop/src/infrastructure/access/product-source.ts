import type { Result } from "@workbench/contracts"
import { ServerError, ToolRefusal, type Account, type CallTool, type ProductProject, type ProductTool } from "@workbench/products"
import { z } from "zod"

import type { OpenSource, ProductSource, SourceAnswer } from "../../application/compare.ts"
import type { ProductLine, Visit } from "./product-line.ts"

type Request = Readonly<Record<string, unknown>>

const argumentsSchema = z.object({ request: z.record(z.string(), z.unknown()) })
/** Every product tool with arguments takes them in one object. */
const requestFieldsSchema = z.object({
  properties: z.object({ request: z.object({ properties: z.record(z.string(), z.unknown()) }) }),
})

/** One product as a source to compare. It only reads. */
export class LineSource implements ProductSource {
  readonly label: string
  readonly #line: ProductLine

  constructor(line: ProductLine) {
    this.label = line.product.label
    this.#line = line
  }

  visit<T>(signal: AbortSignal, work: (source: OpenSource) => Promise<T>): Promise<Result<{ readonly account: Account, readonly value: T }>> {
    return this.#line.visit(signal, async (visit, limit) => ({ account: visit.account, value: await work(this.#open(visit, limit)) }))
  }

  #open(visit: Visit, signal: AbortSignal): OpenSource {
    const call = visit.server.caller(signal)
    return {
      projects: () => visit.projects(),
      reads: async name => {
        await this.#line.catalogue(signal)
        return this.#line.tool(name)?.annotations?.readOnlyHint === true
      },
      argumentsFor: (name, project, request) => argumentsFor(this.#line, name, project, request),
      projectOf: (name, args) => projectOf(this.#line, name, args),
      read: (name, args) => answered(call, name, args),
    }
  }
}

/** The id of the project that a call is about, when its arguments say so in a way the tool reads. */
export function projectOf(line: ProductLine, name: string, args: Request): string | undefined {
  const { projectField, projectOf: ofRecord, ignoresProject } = line.product.reads
  const parsed = argumentsSchema.safeParse(args)
  if (!parsed.success || ignoresProject?.includes(name)) return undefined
  // The product ignores a field its tool doesn't have, so such a field says nothing about the answer.
  const fields = fieldsOf(line.tool(name))
  const request = Object.fromEntries(Object.entries(parsed.data.request).filter(([field]) => fields?.has(field)))
  const named = request[projectField]
  // The record itself decides when a request names both.
  return ofRecord?.(request) ?? (typeof named === "string" ? named : undefined)
}

/** Puts the project into a request, if the tool takes one. */
function argumentsFor(line: ProductLine, name: string, { id }: ProductProject, request: Request): Request {
  const { projectField } = line.product.reads
  const fields = fieldsOf(line.tool(name))
  return fields ? { request: { ...(fields.has(projectField) && { [projectField]: id }), ...request } } : {}
}

async function answered(call: CallTool, name: string, args: Request): Promise<SourceAnswer> {
  try {
    return { refused: false, answer: await call(name, args) }
  } catch (error) {
    if (error instanceof ToolRefusal) return { refused: true, answer: error.answer }
    if (error instanceof ServerError) return { refused: true, answer: error.message }
    throw error
  }
}

/** The names a tool's request can have. Nothing comes back for a tool that takes no request, or that isn't known. */
function fieldsOf(tool: ProductTool | undefined): ReadonlySet<string> | undefined {
  const parsed = requestFieldsSchema.safeParse(tool?.inputSchema)
  return parsed.success ? new Set(Object.keys(parsed.data.properties.request.properties)) : undefined
}
