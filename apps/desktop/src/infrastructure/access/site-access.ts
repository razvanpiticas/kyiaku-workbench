import { unlessAborted } from "@workbench/agents"
import { readToken, type Account } from "@workbench/products"

/** The cookies that a site hides from its own pages, by name. Its sign-in is among them, so whoever signs in, out or over changes them. */
export type Cookies = ReadonlyMap<string, string>

export interface SessionAnswer {
  /** The cookies that belong to this answer. Missing when somebody changed them meanwhile, so that it may be about another account. */
  readonly cookies: Cookies | undefined
  /** Missing when nobody is signed in. */
  readonly accessToken: string | undefined
  /** The product's clock at the answer. This computer's own may be wrong. */
  readonly at: number
}

/** The access of an account that the site keeps signed in while it works as another one. */
export interface Loan {
  readonly accessToken: string
  /** The product's clock at the answer. */
  readonly at: number
  /** False once the member signed that account out of the site. */
  isKept(): Promise<boolean>
}

/** The storage of one product's site, as its tab uses it. */
export interface SiteRealm {
  cookies(): Promise<Cookies>
  /**
   * Asks the site who is signed in, with its cookies. The site renews a token that is about to end, and says so with new
   * cookies. Those are kept only where the old ones still are: they would undo a change of the account made meanwhile.
   */
  ask(signal: AbortSignal): Promise<SessionAnswer>
  /**
   * Asks the site for the access of another account that it keeps, by the account's id. The account that the site works as
   * stays the same, and so does every page. Nothing comes back when the site doesn't keep that account, or can't renew it.
   */
  borrow(account: string, signal: AbortSignal): Promise<Loan | undefined>
  /** Reports that some cookie of the site changed. */
  onCookies(listener: () => void): void
  /** Resolves once every cookie of the site is on the disk. */
  keep(): Promise<void>
}

/** The right to act as an account that is signed in on a product's site, for one request. */
export interface Pass {
  readonly account: Account
  readonly accessToken: string
  /** One of the product's own administrators, who needs no organisation. */
  readonly isAdministrator: boolean
}

interface Kept {
  readonly cookies: Cookies
  readonly until: number
  readonly pass: Pass | undefined
}

interface Lent {
  readonly until: number
  readonly pass: Pass
  readonly loan: Loan
}

interface SiteAccessDependencies {
  readonly realm: SiteRealm
  /** No request leaves before this resolves. */
  readonly ready: Promise<unknown>
  readonly failed: (error: unknown) => void
}

/** A token this close to its end isn't used any more. The sites renew one that is asked for in its last 75 seconds. */
const MARGIN_MS = 30_000
/** How long an answer counts that can't be trusted for longer: nobody is signed in, or the site couldn't renew. */
const SHORT_MS = 5000
/** A page that loads asks for its session many times at once, and every answer sets new cookies. That takes a moment to end. */
const PAUSE_MS = 100
/** A site sets several cookies for one change. */
const CALM_MS = 250
const CHECK_TIMEOUT_MS = 15_000
const CLOSING = "Workbench is closing"

/** The site didn't say who is signed in, or couldn't renew the sign-in. Nothing was done with it. */
export class SignInUnread extends Error {
  override readonly name = "SignInUnread"
}

/**
 * The access of the account that is signed in on one product's site. It comes from the site's own session address, which
 * the site itself uses, with the cookies of its tab. So it needs no page, no open or visible tab and no sign-in of its
 * own, and it follows the member when they switch the account there. A routine goes on as its own account all the same,
 * as long as the site keeps that one signed in. All of it stays in this object and is never written down.
 */
export class SiteAccess {
  readonly #deps: SiteAccessDependencies
  readonly #watchers = new Set<(account: Account | undefined) => void>()
  #isOpen = false
  #kept: Kept | undefined
  #asking: Promise<boolean> | undefined
  /** The site's answer to the question that is under way. */
  #answer: Promise<unknown> | undefined
  #account: Account | undefined
  /** The access of accounts that the site keeps beside the one it works as, by their ids. */
  readonly #lent = new Map<string, Lent>()
  /** One at a time: each renews what the site keeps, and two at once would undo each other. */
  #lending: Promise<unknown> = Promise.resolve()
  #calm: NodeJS.Timeout | undefined

  constructor(deps: SiteAccessDependencies) {
    this.#deps = deps
  }

  /** The product's tab is in use from now on. Until then nobody is signed in there, and its browser storage isn't even touched. */
  open(): void {
    if (this.#isOpen) return
    this.#isOpen = true
    this.#deps.realm.onCookies(() => {
      clearTimeout(this.#calm)
      this.#calm = setTimeout(() => void this.#look(), CALM_MS)
    })
  }

  /** The account that was signed in when the site was asked last. */
  get account(): Account | undefined {
    return this.#account
  }

  /** Reports every other account that signs in, and nothing in place of one that left. */
  watch(watcher: (account: Account | undefined) => void): () => void {
    this.#watchers.add(watcher)
    return () => this.#watchers.delete(watcher)
  }

  /**
   * The pass of this moment. Nothing comes back when nobody is signed in. With `as` it is that account's, also while the
   * site works as another one. When the site doesn't keep it any more, the pass is of whoever is signed in.
   */
  async pass(signal: AbortSignal, as?: string): Promise<Pass | undefined> {
    const pass = await this.#passOfTab(signal)
    if (as === undefined || !pass || pass.account.id === as) return pass
    const borrowed = this.#lending.then(() => this.#borrow(as))
    this.#lending = borrowed.catch(() => undefined)
    return await unlessAborted(borrowed, signal) ?? pass
  }

  async #borrow(account: string): Promise<Pass | undefined> {
    const lent = this.#lent.get(account)
    if (lent && Date.now() < lent.until && await lent.loan.isKept()) return lent.pass
    this.#lent.delete(account)
    if (!this.#isOpen) throw new SignInUnread(CLOSING)
    const answer = this.#deps.realm.borrow(account, AbortSignal.timeout(CHECK_TIMEOUT_MS))
    // What the site renewed has to be kept before the program ends.
    this.#answer = answer
    const loan = await answer.catch((error: unknown) => {
      throw new SignInUnread("The site gave no answer about another account", { cause: error })
    })
    if (!loan) return undefined
    const { endsAt, ...facts } = readToken(loan.accessToken)
    const until = untilOf(endsAt - loan.at)
    if (facts.account.id !== account || until === undefined) return undefined
    const pass = { ...facts, accessToken: loan.accessToken }
    this.#lent.set(account, { until, pass, loan })
    return pass
  }

  async #passOfTab(signal: AbortSignal): Promise<Pass | undefined> {
    if (!this.#isOpen) return undefined
    const until = Date.now() + CHECK_TIMEOUT_MS
    for (;;) {
      if (!this.#isOpen) throw new SignInUnread(CLOSING)
      const kept = this.#kept
      if (kept && Date.now() < kept.until && isSame(kept.cookies, await this.#deps.realm.cookies())) return kept.pass
      if (Date.now() >= until) throw new SignInUnread("The sign-in of the site keeps changing")
      const isOwn = await unlessAborted(this.#askOnce(), signal)
      if (!isOwn) await unlessAborted(new Promise(resolve => setTimeout(resolve, PAUSE_MS)), signal)
    }
  }

  /** The product didn't accept this token. The site is asked for another one before the next request. */
  refused(accessToken: string): void {
    if (this.#kept?.pass?.accessToken === accessToken) this.#kept = undefined
    for (const [account, { pass }] of this.#lent) if (pass.accessToken === accessToken) this.#lent.delete(account)
  }

  /** Asks the site again, which also keeps its sign-in from ending while its tab is closed. */
  async renew(): Promise<void> {
    this.#kept = undefined
    await this.#look()
  }

  /**
   * Before the program ends: the site may have renewed its sign-in a moment ago, or be about to, and the one before it
   * no longer counts there. So this waits for an answer that is on its way, and the site isn't asked again.
   */
  async keep(): Promise<void> {
    if (!this.#isOpen) return
    this.#isOpen = false
    clearTimeout(this.#calm)
    // Whoever asked hears of a failure.
    await this.#answer?.catch(() => undefined)
    await this.#deps.realm.keep()
  }

  async #look(): Promise<void> {
    await this.pass(AbortSignal.timeout(CHECK_TIMEOUT_MS)).catch(this.#deps.failed)
  }

  /** Whoever asks meanwhile gets the same answer. False when the cookies changed under it, so that it counts for nothing. */
  #askOnce(): Promise<boolean> {
    this.#asking ??= this.#ask().finally(() => { this.#asking = undefined })
    return this.#asking
  }

  async #ask(): Promise<boolean> {
    await this.#deps.ready
    const before = await this.#deps.realm.cookies()
    // Without cookies nobody ever signed in there, so a site that the member doesn't use hears nothing.
    if (before.size === 0) {
      this.#keep({ cookies: before, until: Infinity, pass: undefined })
      return true
    }
    if (!this.#isOpen) throw new SignInUnread(CLOSING)
    const answer = this.#deps.realm.ask(AbortSignal.timeout(CHECK_TIMEOUT_MS))
    this.#answer = answer
    const { cookies, accessToken, at } = await answer.catch((error: unknown) => {
      throw new SignInUnread("The site gave no answer", { cause: error })
    })
    if (!cookies) return false
    if (accessToken === undefined) {
      this.#keep({ cookies, until: Date.now() + SHORT_MS, pass: undefined })
      return true
    }
    const { endsAt, ...facts } = readToken(accessToken)
    const until = untilOf(endsAt - at)
    if (until === undefined) throw new SignInUnread("The site couldn't renew the sign-in")
    this.#keep({ cookies, until, pass: { ...facts, accessToken } })
    return true
  }

  #keep(kept: Kept): void {
    this.#kept = kept
    const before = this.#account
    this.#account = kept.pass?.account
    if (before?.id === this.#account?.id) return
    for (const watcher of this.#watchers) watcher(this.#account)
  }
}

/** Until when a token counts by this computer's clock, with so many milliseconds left. Nothing for one that ended. */
function untilOf(left: number): number | undefined {
  return left <= 0 ? undefined : Date.now() + Math.max(left - MARGIN_MS, Math.min(left, SHORT_MS))
}

export function isSame(one: Cookies, other: Cookies): boolean {
  return one.size === other.size && [...one].every(([name, value]) => other.get(name) === value)
}
