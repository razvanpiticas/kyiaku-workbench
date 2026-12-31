import type { Failure, Result } from "@workbench/contracts"
import {
  ConnectionLost, Forbidden, ServerError, SignInRefused, ToolServer,
  type Account, type Catalogue, type Fetch, type ProductDescriptor, type ProductProject, type ProductTool,
} from "@workbench/products"

import type { CatalogueStore, KeptCatalogue } from "./catalogue-store.ts"
import { SignInUnread, type SiteAccess } from "./site-access.ts"

interface ProductLineDependencies {
  readonly product: ProductDescriptor
  readonly access: SiteAccess
  readonly store: CatalogueStore
  readonly fetch: Fetch
  /** For the list of tools, over a connection of its own. It can take megabytes, and would hold up every other answer. */
  readonly fetchList: Fetch
  readonly version: string
  readonly failed: (product: string, error: unknown) => void
}

/** One piece of work at a product. All its requests act as the same account, or aren't sent. */
export interface Visit {
  readonly account: Account
  readonly server: ToolServer
  /** The same server, for the list of its tools. */
  readonly list: ToolServer
  /** The projects that this account sees. */
  projects(): Promise<readonly ProductProject[]>
}

/** Nobody is signed in to the product's site. */
class SignedOut extends Error {}

/** The member switched to another account while something still ran for the one before. */
class AccountChanged extends Error {}

/** The longest a product may work on one request. Whoever asked may stop waiting earlier. */
const WORK_TIMEOUT_MS = 5 * 60_000
/** How long a list of tools counts before the product is asked whether it changed, also after a restart. */
const FRESH_MS = 60 * 60_000

/**
 * The line to one product's tool server, shared by every session. It acts as the account that is signed in on the
 * product's site at the moment a piece of work begins.
 */
export class ProductLine {
  readonly product: ProductDescriptor
  readonly #deps: ProductLineDependencies
  readonly #watchers = new Set<() => void>()
  /** For what nobody waits for. */
  readonly #always = new AbortController().signal
  #kept: KeptCatalogue | undefined
  /** What the product offers other accounts than the one on its tab, for the runs of their routines. */
  readonly #others = new Map<string, KeptCatalogue>()
  #stored: Promise<void> | undefined
  #reading: { readonly account: string, readonly done: Promise<void> } | undefined
  #projects: { readonly account: string, readonly list: readonly ProductProject[] } | undefined

  constructor(deps: ProductLineDependencies) {
    this.product = deps.product
    this.#deps = deps
    // Nobody has to wait for a long list once they ask.
    deps.access.watch(account => { if (account) void this.catalogue(this.#always) })
  }

  /** The account that is signed in now, as far as Workbench knows. */
  get account(): Account | undefined {
    return this.#deps.access.account
  }

  /** Reports that the product offers other tools than before, until the returned function runs. */
  watch(watcher: () => void): () => void {
    this.#watchers.add(watcher)
    return () => this.#watchers.delete(watcher)
  }

  /**
   * Works as the account of this moment from the first request to the last. The work gets a signal that also ends it when
   * the product takes too long. It rejects only when whoever asked gave up. With `as` it is that account, also while the
   * site works as another one, and nothing is sent as any other.
   */
  async visit<T>(signal: AbortSignal, work: (visit: Visit, limit: AbortSignal) => Promise<T>, as?: string): Promise<Result<T>> {
    const { access, failed, product: { id, label } } = this.#deps
    const limit = AbortSignal.any([signal, AbortSignal.timeout(WORK_TIMEOUT_MS)])
    try {
      const pass = await access.pass(limit, as)
      if (!pass) return { ok: false, error: signedOut(label) }
      if (as !== undefined && pass.account.id !== as) throw new AccountChanged()
      return { ok: true, value: await work(this.#visitAs(pass.account, limit, as), limit) }
    } catch (error) {
      const expected = expectedFailure(error, label)
      if (expected) return { ok: false, error: expected }
      if (signal.aborted) throw error
      if (limit.aborted) return refusal("timeout", `${label} didn't answer in time.`, "retry")
      failed(id, error)
      return refusal("uncertain", `${label} couldn't be asked.`, "retry")
    }
  }

  /**
   * What the product offers the account that is signed in, or the one of `as`. It answers at once when that is known, and
   * asks the product beside that now and then. Out of time, or without an account, the latest list there is has to do.
   */
  async catalogue(signal: AbortSignal, as?: string): Promise<Catalogue | undefined> {
    const { access, store, failed, product: { id } } = this.#deps
    // Read once: a second one could end after the product answered, and must not undo that.
    this.#stored ??= store.read(id).then(stored => { this.#kept ??= stored })
    await this.#stored
    const pass = await access.pass(signal, as).catch((error: unknown) => {
      if (!signal.aborted) failed(id, error)
    })
    if (pass) {
      const { account: { id: account } } = pass
      const reading = this.#refresh(account, account === as ? as : undefined)
      if (this.#keptOf(as)?.account !== account) await Promise.race([reading, new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))])
    }
    return this.#keptOf(as)?.catalogue
  }

  /** The tool as the product described it last, to the account of `as` if there is one. */
  tool(name: string, as?: string): ProductTool | undefined {
    return this.#keptOf(as)?.catalogue.tools.find(tool => tool.name === name)
  }

  /** The latest list for the account, or the latest there is. */
  #keptOf(account: string | undefined): KeptCatalogue | undefined {
    if (account === undefined || this.#kept?.account === account) return this.#kept
    return this.#others.get(account) ?? this.#kept
  }

  #visitAs(account: Account, limit: AbortSignal, as?: string): Visit {
    const { access, fetch, fetchList, version } = this.#deps
    const open = (how: Fetch) => new ToolServer({
      endpoint: this.product.toolServer, version, fetch: how,
      token: async () => {
        const pass = await access.pass(limit, as)
        if (!pass) throw new SignedOut()
        if (pass.account.id !== account.id) throw new AccountChanged()
        return pass.accessToken
      },
      refused: token => access.refused(token),
    })
    const server = open(fetch)
    return {
      account, server, list: open(fetchList),
      projects: async () => {
        const list = await this.product.reads.projects(server.caller(limit))
        this.#projects = { account: account.id, list }
        return list
      },
    }
  }

  /** Nothing comes back for a project that this account doesn't see. The list is read again for one that may be new. */
  async projectName(visit: Visit, id: string): Promise<string | undefined> {
    const nameIn = (list: readonly ProductProject[] | undefined) => list?.find(project => project.id.toLowerCase() === id.toLowerCase())?.name
    const known = this.#projects?.account === visit.account.id ? nameIn(this.#projects.list) : undefined
    return known ?? nameIn(await visit.projects())
  }

  /** One question at a time. Nothing happens while the latest answer still counts. */
  #refresh(account: string, as: string | undefined): Promise<void> {
    if (this.#reading?.account === account) return this.#reading.done
    const kept = this.#keptOf(as)
    if (kept?.account === account && Date.now() < kept.at + FRESH_MS) return Promise.resolve()
    const done = this.visit(this.#always, async ({ account: { id }, list }, limit) => {
      const catalogue = await list.catalogue(limit)
      const isOnTab = id === this.account?.id
      if (!isOnTab && as === undefined) return
      const before = isOnTab ? this.#kept : this.#keptOf(id)
      const isNew = before?.account !== id || JSON.stringify(before.catalogue) !== JSON.stringify(catalogue)
      const latest = { account: id, at: Date.now(), catalogue }
      if (isOnTab) {
        // A run may still go on as the account before.
        if (this.#kept && this.#kept.account !== id) this.#others.set(this.#kept.account, this.#kept)
        this.#kept = latest
      } else this.#others.set(id, latest)
      if (isNew) for (const watcher of this.#watchers) watcher()
      if (!isOnTab) return
      await this.#deps.store.write(this.product.id, latest).catch((error: unknown) => this.#deps.failed(this.product.id, error))
    }, as).then(() => { if (this.#reading?.done === done) this.#reading = undefined })
    this.#reading = { account, done }
    return done
  }
}

export function signedOut(label: string): Failure {
  return { code: "invalid", reason: `Nobody is signed in to ${label}. The member can sign in on its tab.`, recovery: "signIn" }
}

/** What can go wrong without a fault in Workbench. */
function expectedFailure(error: unknown, label: string): Failure | undefined {
  if (error instanceof SignedOut) return signedOut(label)
  if (error instanceof AccountChanged) {
    return { code: "stale", reason: `The member switched the account on the ${label} tab while this ran, so it stopped. Start again to act as the new account.`, recovery: "retry" }
  }
  if (error instanceof Forbidden) return { code: "denied", reason: `Access denied. ${label} doesn't let this account use its tools.`, recovery: "review" }
  // Neither of the two was sent, or it was turned away before anything happened.
  if (error instanceof SignInUnread) return { code: "stale", reason: `${label} didn't say who is signed in there. Nothing was sent. Try again.`, recovery: "retry" }
  if (error instanceof SignInRefused) {
    return { code: "stale", reason: `${label} didn't accept the sign-in of its own tab. Nothing was done. The member has to sign in there again.`, recovery: "retry" }
  }
  if (error instanceof ServerError) return { code: "invalid", reason: error.message, recovery: "review" }
  if (error instanceof ConnectionLost) return { code: "offline", reason: `Connection failed. ${label} didn't answer.`, recovery: "retry" }
  return undefined
}

function refusal(code: Failure["code"], reason: string, recovery: Failure["recovery"]): { ok: false, error: Failure } {
  return { ok: false, error: { code, reason, recovery } }
}
