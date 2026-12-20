import type { ConnectionsEvent } from "@workbench/contracts"

export type Connection = ConnectionsEvent["missing"][number]

interface ConnectionsDependencies {
  /** Every agent with every product that it could be connected to. */
  readonly pairs: readonly Connection[]
  /** Whether the member gave this access and it is still kept. Nothing is asked of the product. */
  readonly isGiven: (pair: Connection) => Promise<boolean>
  readonly publish: (event: ConnectionsEvent) => void
  readonly failed: (error: unknown) => void
}

/** Which agents were never connected to which products. A product that refuses an agent is another matter. */
export class Connections {
  readonly #deps: ConnectionsDependencies
  #missing: readonly Connection[] = []
  #last: Promise<void> = Promise.resolve()

  constructor(deps: ConnectionsDependencies) {
    this.#deps = deps
  }

  get state(): ConnectionsEvent {
    return { type: "connections", missing: [...this.#missing] }
  }

  /** One look after the other, so the latest one is what stays. */
  refresh(): Promise<void> {
    this.#last = this.#last.then(async () => {
      const given = await Promise.all(this.#deps.pairs.map(pair => this.#isGiven(pair)))
      this.#missing = this.#deps.pairs.filter((_, index) => !given[index])
      this.#deps.publish(this.state)
    })
    return this.#last
  }

  /** Nobody is told that something is missing when it couldn't be looked up. */
  async #isGiven(pair: Connection): Promise<boolean> {
    try {
      return await this.#deps.isGiven(pair)
    } catch (error) {
      this.#deps.failed(error)
      return true
    }
  }
}
