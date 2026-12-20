import { unlessAborted } from "@workbench/agents"
import type { Profile } from "@workbench/contracts"
import { renewGrant, type AgentAccess, type Grant, type LiveGrant } from "@workbench/products"

import type { GrantStore, VaultState } from "./grant-store.ts"
import type { Link } from "./link.ts"

/** A token this close to its end is renewed first, so it doesn't end on its way. */
const MARGIN_MS = 60_000
/** A renewal that takes longer counts as a lost connection. Workbench waits this long for one before it closes. */
const RENEWAL_TIMEOUT_MS = 15_000

/** One agent's profile and one product. */
export interface Pair {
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
  readonly #tokens = new Map<string, { readonly accessToken: string, readonly until: number }>()
  readonly #watchers = new Set<(pair: Pair) => void>()

  constructor(store: GrantStore) {
    this.#store = store
  }

  vaultState(): Promise<VaultState> {
    return this.#store.vaultState()
  }

  async has({ profile, product }: Pair): Promise<boolean> {
    return await this.#store.read(profile, product) !== undefined
  }

  /** Whether the member gave this access. One that can't be read or that its product refuses counts too. */
  isGiven({ profile, product }: Pair): Promise<boolean> {
    return this.#store.has(profile, product)
  }

  async keep(pair: Pair, grant: Grant): Promise<void> {
    await this.#inTurn(pair, async () => {
      await this.#store.write(pair.profile, pair.product, grant)
      // The token before it may belong to another account.
      this.#tokens.delete(keyOf(pair))
    })
    this.#announce(pair)
  }

  /** Reports every pair that was connected or lost its access, until the returned function runs. */
  watch(watcher: (pair: Pair) => void): () => void {
    this.#watchers.add(watcher)
    return () => this.#watchers.delete(watcher)
  }

  /** A token for the next request. Nothing comes back when there is no grant, or it ended. Rejects with `VaultClosed` like `renew`. */
  async token(pair: Pair, access: AgentAccess, link: Link): Promise<string | undefined> {
    const kept = this.#tokens.get(keyOf(pair))
    if (kept && kept.until > Date.now()) return kept.accessToken
    return (await this.renew(pair, access, link))?.accessToken
  }

  /**
   * Nothing comes back when there is no grant, or it ended and is gone now. Whoever asked may stop waiting, but a renewal
   * that began goes on and is kept, because its answer may hold the only grant that still works. Rejects with `VaultClosed`
   * while the keyring keeps a grant from being read.
   */
  async renew(pair: Pair, access: AgentAccess, link: Link): Promise<LiveGrant | undefined> {
    link.signal.throwIfAborted()
    return unlessAborted(this.#renew(pair, access, link), link.signal)
  }

  /** Resolves once everything that began is kept. */
  async settled(): Promise<void> {
    await Promise.all(this.#turns.values())
  }

  async #renew(pair: Pair, access: AgentAccess, link: Link): Promise<LiveGrant | undefined> {
    const { profile, product } = pair
    let ended = false
    const renewed = await this.#inTurn(pair, async () => {
      const kept = await this.#store.read(profile, product)
      if (!kept) return undefined
      const live = await renewGrant(access, kept, link.apart(RENEWAL_TIMEOUT_MS))
      if (!live) {
        await this.#store.remove(profile, product)
        this.#tokens.delete(keyOf(pair))
        ended = true
        return undefined
      }
      if (live.grant.refreshToken !== kept.refreshToken) await this.#store.write(profile, product, live.grant)
      this.#tokens.set(keyOf(pair), { accessToken: live.accessToken, until: Date.now() + live.expiresIn * 1000 - MARGIN_MS })
      return live
    }, link.signal)
    if (ended) this.#announce(pair)
    return renewed
  }

  #announce(pair: Pair): void {
    for (const watcher of this.#watchers) watcher(pair)
  }

  /** Whoever stops waiting leaves the line. The step before it goes on. */
  async #inTurn<T>(pair: Pair, step: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const key = keyOf(pair)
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

function keyOf({ profile, product }: Pair): string {
  return `${profile.agent}/${profile.profileId}/${product}`
}
