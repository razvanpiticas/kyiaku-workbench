import type { Bounds, Failure, Product, Result, Site } from "@workbench/contracts"

/** What a page that just opened says about the member. */
export type Landing = "content" | "public" | "signIn" | "noAccess"

export interface ViewChange {
  readonly load: Site["load"]
  readonly refused?: NonNullable<Site["refused"]>
  /** The HTTP error the page came with. */
  readonly status?: number
  readonly away?: boolean
  /** Present when a new page opened. */
  readonly landing?: Landing
  /** The page on screen has unsaved changes and didn't make room for another one. */
  readonly stayed?: true
}

/** The page a site begins with: the member's own first one, or the public one for everybody. */
export type Start = "home" | "landing"

/** Why a page may show what is no longer so: a product tool changed the product, or another account signed in on the site. */
export type Staleness = "changed" | "account"

/** Who asked for a page. What the page then sends by itself counts as theirs. */
export type Actor = "agent" | "member"

export interface SiteViews {
  /**
   * Opens the product's site in its isolated view and reports every change of state. `onHeld` hears true when a
   * change that may be the member's was stopped, and false once one of the member's went through or the site went on to
   * another page by itself.
   */
  open(product: string, start: Start, onChange: (change: ViewChange) => void, onHeld: (held: boolean) => void): void
  close(product: string): void
  /** Closes the view and removes everything its site keeps on this computer, the sign-in included. */
  forget(product: string): Promise<void>
  reload(product: string): void
  /** Goes back to the start in the same view. */
  begin(product: string, start: Start): void
  /**
   * Opens another page of the product in the same view, with the site's own navigation where it can. `keep` leaves a page
   * that is there already, unless something changed the product since it was loaded, or the record is only seen on its own page.
   */
  visit(product: string, address: string, by: Actor, keep: boolean): void
  /**
   * Something changed the product's records from outside its page, which doesn't hear of it, or another account signed
   * in. A site of the navigation contract fetches a change again without a new document. Another account's page loads anew.
   */
  outdated(product: string, why: Staleness): void
  /** Shows this product's view alone, or none. */
  show(product: string | undefined): void
  /** Gives the keyboard to the product's page. */
  focus(product: string): void
  /** Whether the page on screen keeps the member's work when the sign-in ends, and offers the sign-in itself. */
  keepsWork(product: string): boolean
  place(bounds: Bounds | undefined): void
}

/** Refused means that the product itself said so. */
export type Standing = "signedIn" | "signedOut" | "refused"

/** Who is signed in to a product's site, and what the product thinks of them. */
export interface Membership {
  readonly standing: Standing
  readonly account?: { readonly id: string, readonly name: string }
}

export interface Memberships {
  /** Rejects when the product can't be reached. */
  read(product: string): Promise<Membership>
}

/** Why a page stays although somebody wanted to open another one in its place. */
export const UNSAVED_CHANGES: Failure = {
  code: "invalid",
  reason: "The page on screen has unsaved changes, so it stays open. The member has to save or discard them first.",
  recovery: "review",
}

interface RealmState {
  readonly tabs: Site[]
  readonly active: string
  /** Why the kept sign-ins aren't saved. */
  readonly unsaved?: string
}

interface RealmListener {
  publish(state: RealmState): void
  /** Nobody is signed in to this product's site any more. */
  left(product: string): void
  /** Receives the products whose sign-in this computer keeps, after each change. */
  keep(products: string[]): Promise<Result<unknown>>
  failed(product: string, step: "checking" | "forgetting", error: unknown): void
}

interface RealmDependencies {
  readonly products: readonly Product[]
  readonly views: SiteViews
  readonly memberships: Memberships
  readonly listener: RealmListener
}

/** Keeps one tab for every product, and shows what is the member's only while the product admits the member. */
export class RealmAccess {
  readonly products: readonly Product[]
  readonly #deps: RealmDependencies
  readonly #sites = new Map<string, Site>()
  readonly #kept = new Set<string>()
  /** Number of the latest membership check per product. An answer to an older one no longer counts. */
  readonly #checks = new Map<string, number>()
  /** Products whose site has a view. The others load nothing before somebody looks at them. */
  readonly #viewed = new Set<string>()
  /** Products that still lose the session of a refused account, which would open the site again. */
  readonly #forgetting = new Set<string>()
  /** Each waits for a state that a later change may bring. */
  readonly #waiting = new Set<() => void>()
  /** Products whose page refused to make room for another one, until somebody asks. */
  readonly #stayed = new Set<string>()
  #active: string
  /** False before the kept sign-ins are known. No product hears of this computer until then. */
  #started = false
  /** False while the window covers the site with another screen. */
  #placed = false
  #unsaved: string | undefined

  constructor(deps: RealmDependencies) {
    const [first] = deps.products
    if (!first) throw new Error("No product is registered")
    this.products = deps.products
    this.#deps = deps
    this.#active = first.id
    for (const { id } of deps.products) this.#sites.set(id, { product: id, access: "signedOut", load: "loading" })
  }

  get state(): RealmState {
    return {
      tabs: this.products.flatMap(({ id }) => this.#sites.get(id) ?? []),
      active: this.#active,
      ...(this.#unsaved !== undefined && { unsaved: this.#unsaved }),
    }
  }

  /** True for a product that confirmed the member, whatever its page shows. */
  admits(product: string): boolean {
    return this.#sites.get(product)?.access === "member"
  }

  /** The product whose page the member sees at this moment, once it confirmed the member and its page is there. */
  get onScreen(): Product | undefined {
    return this.#inSight("ready")
  }

  /** The product whose page the member would see now if it had loaded. */
  get interrupted(): Product | undefined {
    return this.#inSight("failed")
  }

  #inSight(load: Site["load"]): Product | undefined {
    const site = this.#sites.get(this.#active)
    if (!this.#placed || site?.access !== "member" || site.load !== load) return undefined
    return this.products.find(({ id }) => id === site.product)
  }

  /** Asks every product the member signed in to whether that still counts. */
  async restore(kept: readonly string[]): Promise<void> {
    this.#started = true
    const products = this.products.filter(({ id }) => kept.includes(id)).map(({ id }) => id)
    for (const product of products) this.#kept.add(product)
    this.#active = products[0] ?? this.#active
    this.#beginActive()
    await Promise.all(products.map(product => this.#begin(product)))
  }

  /** Selects a product's tab. One that nobody looked at yet opens now. */
  open(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site) return unknownProduct()
    // The account may have lost its access since the page was loaded.
    if (site.access === "member") void this.#recheck(product, "content")
    else if (!this.#viewed.has(product)) void this.#begin(product)
    if (this.#unsaved !== undefined) void this.#save()
    return this.#select(product)
  }

  /** Selects a product's tab, with the site's own sign-in on it unless the member is signed in already. */
  signIn(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site) return unknownProduct()
    // Nothing of a refused account may meet the next one, so its page waits until everything is gone.
    const isSignedIn = site.access === "member" && site.account !== undefined
    if (isSignedIn || site.access === "checking" || this.#forgetting.has(product)) return this.open(product)
    // The member's own first page sends a stranger to the sign-in, and comes back after it.
    if (this.#viewed.has(product)) this.#deps.views.begin(product, "home")
    else this.#openView(product, "home")
    return this.#select(product)
  }

  /** Another account signed in on the product's site, or nobody is signed in there any more. Its page says the rest. */
  identified(product: string, account: string | undefined): void {
    const site = this.#sites.get(product)
    if (site?.access === "member") this.#name(product, account)
  }

  reload(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site) return unknownProduct()
    if (this.#viewed.has(product)) this.#deps.views.reload(product)
    else void this.#begin(product)
    return { ok: true, value: site }
  }

  /** The way out of a page that keeps failing. */
  home(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site || !this.#viewed.has(product)) return this.reload(product)
    this.#deps.views.begin(product, site.access === "member" ? "home" : "landing")
    return { ok: true, value: site }
  }

  /**
   * Opens a page in the product's own tab, selects it and waits for the page. Only a product that the member uses has one.
   * `keep` leaves the page on screen if it is that one and up to date.
   */
  async visit(product: string, address: string, by: Actor, signal: AbortSignal, keep = false): Promise<Result<Site>> {
    if (!this.admits(product)) return refuse("invalid", "Sign in to that product first.", "signIn")
    this.#stayed.delete(product)
    // Whoever waits for the new page must not take the old one for it.
    this.#change(product, { load: "loading" })
    this.#deps.views.visit(product, address, by, keep)
    const selected = this.#select(product)
    await this.settled(product, signal)
    return this.takeStayed(product) ? { ok: false, error: UNSAVED_CHANGES } : selected
  }

  /** Something changed the product's records from outside its page, so the next page of it shows them anew. */
  outdated(product: string, why: Staleness): void {
    if (this.#viewed.has(product)) this.#deps.views.outdated(product, why)
  }

  /** True once after the product's page refused to be left because of unsaved changes. */
  takeStayed(product: string): boolean {
    return this.#stayed.delete(product)
  }

  /** Resolves once the product's tab shows a page or says why it can't. */
  settled(product: string, signal: AbortSignal): Promise<void> {
    return this.#until(() => {
      const site = this.#sites.get(product)
      return site === undefined || (site.load !== "loading" && site.access !== "checking")
    }, signal)
  }

  /** Resolves once the member sees this product's page. */
  seen(product: string, signal: AbortSignal): Promise<void> {
    return this.#until(() => this.onScreen?.id === product, signal)
  }

  /** The member moved the keyboard into the product's page. */
  enter(product: string): void {
    if (this.#viewed.has(product)) this.#deps.views.focus(product)
  }

  /** The member read that a change was stopped. */
  dismissHeld(product: string): void {
    this.#hold(product, false)
  }

  place(bounds: Bounds | undefined): void {
    this.#placed = bounds !== undefined
    this.#deps.views.place(bounds)
    this.#beginActive()
    this.#wake()
  }

  #until(reached: () => boolean, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(signal.reason)
    if (reached()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const end = () => {
        this.#waiting.delete(check)
        signal.removeEventListener("abort", abort)
      }
      const abort = () => {
        end()
        reject(signal.reason)
      }
      const check = () => {
        if (!reached()) return
        end()
        resolve()
      }
      signal.addEventListener("abort", abort, { once: true })
      this.#waiting.add(check)
    })
  }

  #wake(): void {
    for (const check of [...this.#waiting]) check()
  }

  #select(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site) return unknownProduct()
    this.#active = product
    this.#announce()
    return { ok: true, value: site }
  }

  /** The member sees the tab that is active from the start without choosing it. */
  #beginActive(): void {
    if (!this.#placed || !this.#started || this.#viewed.has(this.#active)) return
    if (this.#sites.get(this.#active)?.access === "signedOut") void this.#begin(this.#active)
  }

  /** Opens the site with the member's own first page, or with its landing page while nobody is signed in there. */
  async #begin(product: string): Promise<void> {
    if (this.#forgetting.has(product)) return
    this.#change(product, { access: "checking", load: "loading" })
    await this.#admit(product, {
      admitted: () => this.#openView(product, "home"),
      signedOut: () => this.#end(product),
      // An account that never counted here reads the product's own explanation.
      refused: () => this.#kept.has(product) ? this.#deny(product) : this.#openView(product, "home"),
    })
  }

  #openView(product: string, start: Start): void {
    this.#viewed.add(product)
    this.#deps.views.open(product, start, change => this.#follow(product, change), held => this.#hold(product, held))
  }

  /** Goes on only after the product itself answered that it admits the member. */
  async #admit(
    product: string, { admitted, signedOut, refused }: Readonly<Record<"admitted" | "signedOut" | "refused", () => void>>, status?: number,
  ): Promise<void> {
    const standing = await this.#ask(product)
    switch (standing) {
      case undefined:
        return
      case "unknown":
        this.#fail(product, status)
        return
      case "signedIn":
        admitted()
        return
      case "signedOut":
        signedOut()
        return
      case "refused":
        refused()
    }
  }

  /** Asks again about a page that the member may see. A lost connection takes nothing away. */
  async #recheck(product: string, shown: "content" | "public"): Promise<void> {
    const standing = await this.#ask(product)
    const isMember = this.admits(product)
    switch (standing) {
      case "refused":
        // Anyone may read a public page, also with an account that has no organisation yet.
        if (isMember) this.#deny(product)
        return
      case "signedIn":
        if (!isMember) this.#welcome(product)
        return
      case "signedOut":
        // After signing out on the site the member may stay on a page that anyone can read. A page that keeps the member's
        // work stays as it is: it offers the sign-in itself, and what the member did since would go with it.
        if (shown === "public" && isMember) this.#leave(product)
        if (shown === "content" && !this.#deps.views.keepsWork(product)) this.#end(product)
        return
      case undefined:
      case "unknown":
    }
  }

  /** Nothing comes back when a later check, or the end of the view, made the answer worthless. */
  async #ask(product: string): Promise<Standing | "unknown" | undefined> {
    const check = this.#startCheck(product)
    const { standing, account } = await this.#deps.memberships.read(product).catch((error: unknown) => {
      this.#deps.listener.failed(product, "checking", error)
      return { standing: "unknown" as const, account: undefined }
    })
    if (this.#checks.get(product) !== check) return undefined
    if (standing !== "unknown") this.#name(product, account?.name)
    return standing
  }

  #name(product: string, account: string | undefined): void {
    const site = this.#sites.get(product)
    if (!site) throw new Error(`${product} was named without a tab`)
    if (site.account === account) return
    const { account: _account, ...rest } = site
    this.#sites.set(product, { ...rest, ...(account !== undefined && { account }) })
    this.#announce()
  }

  #startCheck(product: string): number {
    const check = (this.#checks.get(product) ?? 0) + 1
    this.#checks.set(product, check)
    return check
  }

  #follow(product: string, { load, refused, landing, status, away, stayed }: ViewChange): void {
    const site = this.#sites.get(product)
    if (!site) throw new Error(`${product} reported a page without a tab`)
    if (stayed) this.#stayed.add(product)
    // The error of a page that opened all the same is on that page.
    const problem = load === "failed" ? { ...(status !== undefined && { status }), ...(away && { away }) } : {}
    // A page may try to save while it is left, so what was held back then stays on record for the next page.
    const held = load !== "loading" && site.held
    this.#sites.set(product, { product, access: site.access, ...(site.account !== undefined && { account: site.account }), load, ...(refused && { refused }), ...(held && { held }), ...problem })
    if (landing) this.#land(product, site.access, landing, status)
    else this.#announce()
  }

  #hold(product: string, held: boolean): void {
    const site = this.#sites.get(product)
    if (!site) throw new Error(`${product} reported a change without a tab`)
    if (held === (site.held ?? false)) return
    const { held: _held, ...rest } = site
    this.#sites.set(product, { ...rest, ...(held && { held }) })
    this.#announce()
  }

  #land(product: string, access: Site["access"], landing: Landing, status: number | undefined): void {
    // Whatever is still being asked was about the page before this one.
    this.#startCheck(product)
    const restoring = access === "checking" && this.#kept.has(product)
    // Pages other than the content may be seen while nobody is confirmed.
    const open = access === "checking" ? "signedOut" : access
    switch (landing) {
      case "content":
        if (access === "member") {
          this.#announce()
          void this.#recheck(product, "content")
          return
        }
        // The site may still open for an account that was removed, so its page waits for the product's answer.
        this.#change(product, { access: "checking" })
        void this.#admit(product, {
          admitted: () => this.#welcome(product),
          signedOut: () => {
            if (restoring) this.#end(product)
            // The product answered a stranger with an error in place of its sign-in. No session ended.
            else if (status !== undefined) this.#fail(product, status)
            else this.#change(product, { access: "signedOut" })
          },
          refused: () => this.#deny(product),
        }, status)
        return
      case "public":
        this.#change(product, { access: open })
        void this.#recheck(product, "public")
        return
      case "signIn":
        if (restoring) {
          this.#end(product)
          return
        }
        this.#leave(product)
        return
      case "noAccess":
        // A kept sign-in that can't even open the first page lost its access.
        if (restoring) {
          this.#deny(product)
          return
        }
        // Otherwise the member reads the product's own explanation. It may refuse a single page only.
        this.#change(product, { access: open })
        if (access === "member") void this.#recheck(product, "content")
    }
  }

  /** Shows the page that opened, and counts the product from now on. */
  #welcome(product: string): void {
    if (!this.#kept.has(product)) {
      this.#kept.add(product)
      void this.#save()
    }
    this.#change(product, { access: "member" })
  }

  /** Nothing can be shown. Reload asks again. */
  #fail(product: string, status: number | undefined): void {
    this.#closeView(product)
    this.#change(product, { load: "failed", ...(status !== undefined && { status }) })
  }

  /** Nobody is signed in there any more. The page on screen stays. */
  #leave(product: string): void {
    this.#deps.listener.left(product)
    this.#release(product)
    this.#change(product, { access: "signedOut" })
  }

  /** Nobody is signed in, and what the site showed may be the member's. Its landing page takes the place of that. */
  #end(product: string): void {
    this.#closeView(product)
    this.#change(product, { load: "loading" })
    this.#leave(product)
    this.#openView(product, "landing")
  }

  /** Takes the product's content away at once, with everything the site kept for the account. */
  #deny(product: string): void {
    this.#startCheck(product)
    this.#viewed.delete(product)
    this.#deps.listener.left(product)
    this.#release(product)
    this.#forgetting.add(product)
    this.#change(product, { access: "denied", load: "loading" })
    void this.#deps.views.forget(product).catch((error: unknown) => {
      this.#deps.listener.failed(product, "forgetting", error)
    }).then(() => {
      this.#forgetting.delete(product)
      this.#openView(product, "landing")
    })
  }

  #closeView(product: string): void {
    this.#startCheck(product)
    this.#viewed.delete(product)
    this.#deps.views.close(product)
  }

  /** The next start asks this product nothing. */
  #release(product: string): void {
    if (this.#kept.delete(product)) void this.#save()
  }

  async #save(): Promise<void> {
    const saved = await this.#deps.listener.keep([...this.#kept])
    const unsaved = saved.ok ? undefined : saved.error.reason
    if (unsaved === this.#unsaved) return
    this.#unsaved = unsaved
    this.#announce()
  }

  #change(product: string, change: Partial<Pick<Site, "access" | "load" | "status">>): void {
    const site = this.#sites.get(product)
    if (!site) throw new Error(`${product} changed without a tab`)
    // What failed before says nothing about another load.
    const { status: _status, away: _away, ...rest } = site
    this.#sites.set(product, { ...(change.load === undefined ? site : rest), ...change })
    this.#announce()
  }

  #announce(): void {
    const isKnown = this.#sites.get(this.#active)?.access !== "checking"
    this.#deps.views.show(isKnown ? this.#active : undefined)
    this.#deps.listener.publish(this.state)
    this.#wake()
  }
}

function unknownProduct(): Result<Site> {
  return refuse("unsupported", "That product isn't registered.", "instructions")
}

function refuse(code: Failure["code"], reason: string, recovery: Failure["recovery"]): Result<Site> {
  return { ok: false, error: { code, reason, recovery } }
}
