import type { Profile } from "@workbench/contracts"
import { renewGrant, type AgentAccess, type Grant, type LiveGrant } from "@workbench/products"

import type { GrantStore } from "./grant-store.ts"
import type { Link } from "./link.ts"

/** One agent's profile and one product. */
interface Pair {
  readonly profile: Profile
  readonly product: string
}

/**
 * Renews and replaces grants, one step at a time for each pair. A product may make the old grant worthless with every
 * renewal, so two renewals from the same grant would lose the access.
 */
export class LiveGrants {
  readonly #store: GrantStore
  readonly #turns = new Map<string, Promise<unknown>>()

  constructor(store: GrantStore) {
    this.#store = store
  }

  available(): Promise<boolean> {
    return this.#store.available()
  }

  async has({ profile, product }: Pair): Promise<boolean> {
    return await this.#store.read(profile, product) !== undefined
  }

  keep(pair: Pair, grant: Grant): Promise<void> {
    return this.#inTurn(pair, () => this.#store.write(pair.profile, pair.product, grant))
  }

  /** Nothing comes back when there is no grant, or it ended and is gone now. */
  renew(pair: Pair, access: AgentAccess, link: Link): Promise<LiveGrant | undefined> {
    const { profile, product } = pair
    return this.#inTurn(pair, async () => {
      const kept = await this.#store.read(profile, product)
      if (!kept) return undefined
      const live = await renewGrant(access, kept, link.fetch)
      if (!live) await this.#store.remove(profile, product)
      else if (live.grant.refreshToken !== kept.refreshToken) await this.#store.write(profile, product, live.grant)
      return live
    }, link.signal)
  }

  /** Whoever stops waiting leaves the line. The step before it goes on. */
  async #inTurn<T>({ profile, product }: Pair, step: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const key = `${profile.agent}/${profile.profileId}/${product}`
    const before = this.#turns.get(key) ?? Promise.resolve()
    const done = Promise.withResolvers<undefined>()
    this.#turns.set(key, before.then(() => done.promise))
    try {
      await (signal ? unlessAborted(before, signal) : before)
      return await step()
    } finally {
      done.resolve(undefined)
    }
  }
}

async function unlessAborted(waiting: Promise<unknown>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const aborted = Promise.withResolvers<never>()
  const stop = () => aborted.reject(signal.reason)
  signal.addEventListener("abort", stop, { once: true })
  try {
    await Promise.race([waiting, aborted.promise])
  } finally {
    signal.removeEventListener("abort", stop)
  }
}
