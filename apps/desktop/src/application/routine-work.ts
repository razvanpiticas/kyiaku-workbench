/** What the program does for the member's routines, with or without a window. */
export interface RoutineWork {
  /** Asks what is due on this computer and starts it. A check that is asked for while one goes on joins it. */
  check(): Promise<void>
  /** Resolves once no check goes on, no routine runs and none waits, so that the program may end. */
  idle(): Promise<void>
  /** Ends the routines that run. */
  dispose(): Promise<void>
}

/** When the helper starts Workbench without its window. */
export interface WakePlan {
  /** Without a time nothing wakes this computer. */
  set(at: Date | undefined): Promise<void>
}

/** The work of a Workbench that runs no routines on this computer: nothing is ever due, and nothing has to wake it. */
export class NoRoutines implements RoutineWork {
  readonly #wake: WakePlan
  #checking: Promise<void> | undefined

  constructor(wake: WakePlan) {
    this.#wake = wake
  }

  check(): Promise<void> {
    this.#checking ??= this.#wake.set(undefined).finally(() => { this.#checking = undefined })
    return this.#checking
  }

  /** Whoever asked for the check hears why it failed. */
  async idle(): Promise<void> {
    await this.#checking?.catch(() => undefined)
  }

  dispose(): Promise<void> {
    return Promise.resolve()
  }
}
