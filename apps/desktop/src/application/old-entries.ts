import type { ProductRoutine, ThisComputer } from "./routine-rows.ts"

/** What a product's plugin added to this computer's own scheduler. A routine that Workbench runs here needs it no more. */
export interface PluginEntries {
  isThere(product: string, routine: string): Promise<boolean>
  /** Answers with what kept it from being removed. */
  remove(product: string, routine: string): Promise<string | undefined>
}

interface OldEntriesDependencies {
  readonly computer: ThisComputer
  readonly entries: PluginEntries
  readonly failed: (step: "clearing", error: unknown) => void
}

interface EntryOwner {
  readonly source: { readonly id: string, readonly product: string }
  readonly routine: ProductRoutine
}

/** The plugin's entries of the routines that Workbench runs here, and why one of them couldn't be removed. */
export class OldEntries {
  readonly #deps: OldEntriesDependencies
  /** Why an entry is still there, by the routine's row. */
  readonly #left = new Map<string, string>()

  constructor(deps: OldEntriesDependencies) {
    this.#deps = deps
  }

  /** Why the entry of the routine in this row is still there. Nothing comes back when none is known of. */
  reasonOf(row: string): string | undefined {
    return this.#left.get(row)
  }

  /** Whether the plugin has an entry for it here. Where the scheduler doesn't say, the computer that runs it tells. */
  async isThere({ source, routine }: EntryOwner): Promise<boolean> {
    try {
      return await this.#deps.entries.isThere(source.product, routine.id)
    } catch (error) {
      this.#deps.failed("clearing", error)
      return this.#left.has(`${source.id}/${routine.id}`) || isOnPluginHere(routine, this.#deps.computer)
    }
  }

  /**
   * Removes the plugin's entry of a routine that Workbench runs here from now on. The product refuses whatever it still
   * starts, so one that stays is only said.
   */
  async clear(before: EntryOwner): Promise<void> {
    const { source, routine } = before
    const row = `${source.id}/${routine.id}`
    const reason = await this.isThere(before) ? await this.#remove(source.product, routine.id) : undefined
    if (reason === undefined) this.#left.delete(row)
    else this.#left.set(row, reason)
  }

  async #remove(product: string, routine: string): Promise<string | undefined> {
    try {
      return await this.#deps.entries.remove(product, routine)
    } catch (error) {
      this.#deps.failed("clearing", error)
      return "this computer's scheduler didn't answer"
    }
  }
}

/** True when the product's plugin runs the routine, and on this very computer. The plugin's id for it is another one. */
export function isOnPluginHere({ runner }: ProductRoutine, computer: ThisComputer): boolean {
  return runner?.kind === "Plugin" && runner.computerName === computer.name
}
