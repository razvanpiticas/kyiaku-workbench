import type { Updates } from "../updates.ts"

interface WorkbenchUpdateDependencies {
  readonly updates: Pick<Updates, "state" | "retry">
  /** Asks in Workbench's own window first when a restart ends something. */
  readonly restart: () => void
}

/** Brings Workbench up to date for a page that needs a newer one than this. */
export class WorkbenchUpdate {
  readonly #deps: WorkbenchUpdateDependencies
  readonly #waiting = new Set<() => void>()

  constructor(deps: WorkbenchUpdateDependencies) {
    this.#deps = deps
  }

  /** The state of the updates changed. */
  changed(): void {
    for (const look of [...this.#waiting]) look()
  }

  /** Answers true once a newer version is on its way. It is started as soon as it is ready. */
  async begin(): Promise<boolean> {
    const { updates, restart } = this.#deps
    const checked = updates.retry().then(() => {
      if (this.#status === "ready") restart()
    })
    const { promise: downloads, resolve } = Promise.withResolvers<undefined>()
    const look = () => { if (this.#status === "downloading") resolve(undefined) }
    this.#waiting.add(look)
    await Promise.race([checked, downloads]).finally(() => this.#waiting.delete(look))
    return this.#status === "downloading" || this.#status === "ready"
  }

  get #status() {
    return this.#deps.updates.state.update?.status
  }
}
