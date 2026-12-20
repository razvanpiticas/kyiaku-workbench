import type { Result, Routine } from "@workbench/contracts"
import { nextTime, type CallTool, type ProductRoutine } from "@workbench/products"

import type { RoutineSource } from "../../application/presence.ts"
import type { ProductLine } from "./product-line.ts"

interface RoutinesDependencies {
  readonly now: () => Date
  readonly failed: (product: string, error: unknown) => void
}

const READ_TIMEOUT_MS = 15_000

/** One product's routines, read as the account that is signed in on its site. Nothing is changed there. */
export class ProductRoutines implements RoutineSource {
  readonly #line: ProductLine
  readonly #read: (call: CallTool) => Promise<ProductRoutine[]>
  readonly #deps: RoutinesDependencies

  constructor(line: ProductLine, read: (call: CallTool) => Promise<ProductRoutine[]>, deps: RoutinesDependencies) {
    this.#line = line
    this.#read = read
    this.#deps = deps
  }

  async read(signal: AbortSignal): Promise<Result<readonly Routine[]>> {
    const { label } = this.#line.product
    const limit = AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)])
    try {
      const routines = await this.#line.visit(limit, ({ server }, end) => this.#read(server.caller(end)))
      if (routines.ok) return { ok: true, value: routines.value.map(routine => this.#row(routine)) }
      // Several products share one list, so each names itself.
      return routines.error.recovery === "signIn" ? { ok: false, error: { ...routines.error, reason: `Sign in to ${label} to see its routines.` } } : routines
    } catch (error) {
      if (signal.aborted) throw error
      return { ok: false, error: { code: "timeout", reason: `${label} didn't answer in time.`, recovery: "retry" } }
    }
  }

  #row({ id, project, name, schedule, timeZone, isEnabled }: ProductRoutine): Routine {
    const { product } = this.#line
    const next = isEnabled ? this.#next(schedule, timeZone) : undefined
    return {
      id: `${product.id}/${id}`,
      label: `${product.label} · ${project} · ${name}`,
      // The product's switch is for everyone. Workbench has no way yet to choose this computer for a routine.
      selected: false,
      ...(next && { nextUtc: next.toISOString() }),
    }
  }

  /** A schedule that can't be read leaves out the time and nothing else. */
  #next(schedule: string, timeZone: string): Date | undefined {
    try {
      return nextTime(schedule, timeZone, this.#deps.now())
    } catch (error) {
      this.#deps.failed(this.#line.product.id, error)
      return undefined
    }
  }
}
