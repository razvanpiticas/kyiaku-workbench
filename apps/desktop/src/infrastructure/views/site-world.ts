import { unlessAborted } from "@workbench/agents"
import { z } from "zod"

import type { SiteConnection, SiteFrame } from "./site-connection.ts"

const worldSchema = z.object({ executionContextId: z.int() })
const evaluatedSchema = z.object({ result: z.object({ value: z.unknown().optional() }), exceptionDetails: z.unknown().optional() })
const calledSchema = z.object({ name: z.string(), executionContextId: z.int(), payload: z.string() })

type Functions<Api> = { readonly [Name in keyof Api]: (...args: never[]) => unknown }

interface WorldOptions {
  readonly connection: SiteConnection
  /** Names the world. Two scripts with different names never see each other. */
  readonly name: string
  /** Runs once in every document, and puts the script's functions under the same name. It gets what `parts` make, and then `values`. */
  readonly install: (...parts: never[]) => void
  /** Functions that make what the script needs. Each is sent as text, like the script itself. */
  readonly parts?: readonly (() => unknown)[]
  readonly values?: readonly unknown[]
  /** Hears what the script says by calling `workbenchReport`. */
  readonly report?: (message: string) => void
}

const REPORT = "workbenchReport"

/**
 * One script of Workbench in a JavaScript world of its own: it sees the page's elements, but no script of the page sees
 * it. Agents never choose what runs there.
 */
export class SiteWorld<Api extends Functions<Api>> {
  readonly #options: WorldOptions
  #installed: { readonly loader: string, readonly context: number } | undefined
  /** Ends once no call looks for the script any more. */
  #looking: Promise<unknown> = Promise.resolve()
  readonly #unlisten: (() => void) | undefined

  constructor(options: WorldOptions) {
    this.#options = options
    const { report } = options
    this.#unlisten = report && options.connection.listen((method, params) => {
      if (method !== "Runtime.bindingCalled") return
      const { name, executionContextId, payload } = calledSchema.parse(params)
      if (name === REPORT && executionContextId === this.#installed?.context) report(payload)
    })
  }

  release(): void {
    this.#unlisten?.()
    this.#options.connection.release(this)
  }

  frame(signal: AbortSignal): Promise<SiteFrame> {
    return this.#options.connection.frame(this, signal)
  }

  /** Runs one function of the script in the document that is there now. */
  async run<Name extends keyof Api & string>(name: Name, args: Parameters<Api[Name]>, signal: AbortSignal): Promise<ReturnType<Api[Name]>> {
    const context = await this.#context(signal)
    const expression = `${this.#options.name}.${name}(${args.map(value => JSON.stringify(value)).join()})`
    return await this.#evaluate(expression, context, signal) as ReturnType<Api[Name]>
  }

  /** One call after another. A second script in the same document would end what the first one does there. */
  #context(signal: AbortSignal): Promise<number> {
    const context = unlessAborted(this.#looking, signal).then(() => this.#enter(signal))
    this.#looking = Promise.allSettled([this.#looking, context])
    return context
  }

  async #enter(signal: AbortSignal): Promise<number> {
    const { connection, name, install, parts = [], values = [], report } = this.#options
    const { id, loader } = await this.frame(signal)
    if (this.#installed?.loader === loader) return this.#installed.context
    const { executionContextId } = worldSchema.parse(await connection.send(this, "Page.createIsolatedWorld", { frameId: id, worldName: name }, signal))
    if (report) await connection.send(this, "Runtime.addBinding", { name: REPORT, executionContextName: name }, signal)
    const args = [...parts.map(part => `(${String(part)})()`), ...values.map(value => JSON.stringify(value))]
    await this.#evaluate(`(${String(install)})(${args.join()})`, executionContextId, signal)
    this.#installed = { loader, context: executionContextId }
    return executionContextId
  }

  async #evaluate(expression: string, contextId: number, signal: AbortSignal): Promise<unknown> {
    const answer = evaluatedSchema.parse(await this.#options.connection.send(this, "Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true }, signal))
    if (answer.exceptionDetails !== undefined) throw new Error("The page script failed")
    return answer.result.value
  }
}
