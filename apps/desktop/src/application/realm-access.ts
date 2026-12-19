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
}

export interface SiteViews {
  /** Opens the product's own page in its isolated view and reports every change of state. */
  open(product: string, onChange: (change: ViewChange) => void): void
  close(product: string): void
  /** Closes the view and removes everything its site keeps on this computer, the sign-in included. */
  forget(product: string): Promise<void>
  reload(product: string): void
  /** Opens the product's first page in the same view. */
  home(product: string): void
  /** Shows this product's view alone, or none. */
  show(product: string | undefined): void
  place(bounds: Bounds | undefined): void
}

/** Refused means that the product itself said so. */
export type Standing = "signedIn" | "signedOut" | "refused"

export interface Memberships {
  /** Rejects when the product can't be reached. */
  read(product: string): Promise<Standing>
}

interface RealmState {
  readonly open: Site[]
  readonly active?: string
  /** Why the kept products aren't saved. */
  readonly unsaved?: string
}

interface RealmListener {
  publish(state: RealmState): void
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

/** Keeps the website tabs, and shows a product only while it admits the member. */
export class RealmAccess {
  readonly products: readonly Product[]
  readonly #deps: RealmDependencies
  readonly #sites = new Map<string, Site>()
  readonly #kept = new Set<string>()
  /** Number of the latest membership check per product. An answer to an older one no longer counts. */
  readonly #checks = new Map<string, number>()
  /** Ends once the session of a refused account is gone. */
  readonly #forgetting = new Map<string, Promise<void>>()
  #active: string | undefined
  #unsaved: string | undefined

  constructor(deps: RealmDependencies) {
    this.products = deps.products
    this.#deps = deps
  }

  get state(): RealmState {
    const open = this.products.flatMap(({ id }) => this.#sites.get(id) ?? [])
    return {
      open,
      ...(this.#active !== undefined && { active: this.#active }),
      ...(this.#unsaved !== undefined && { unsaved: this.#unsaved }),
    }
  }

  /** Brings back the products the member signed in to, each only after the product confirmed the member. */
  async restore(kept: readonly string[]): Promise<void> {
    const products = this.products.filter(({ id }) => kept.includes(id)).map(({ id }) => id)
    for (const product of products) {
      this.#kept.add(product)
      this.#sites.set(product, { product, access: "checking", load: "loading" })
    }
    this.#active = products[0]
    this.#announce()
    await Promise.all(products.map(product => this.#admit(product, () => this.#openView(product), () => this.#end(product))))
  }

  /** Shows the product's own sign-in, or its first page when the member is already signed in. */
  async signIn(product: string): Promise<Result<Site>> {
    if (!this.products.some(({ id }) => id === product)) return refuse("unsupported", "That product isn't registered.", "instructions")
    // The session of a refused account would open the site again in place of its sign-in form.
    await this.#forgetting.get(product)
    const site = this.#sites.get(product)
    if (!site || site.access === "ended" || site.access === "denied") {
      this.#sites.set(product, { product, access: "signIn", load: "loading" })
      this.#openView(product)
    }
    return this.#select(product)
  }

  open(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site || site.access === "denied") return notOpen()
    // The account may have lost its access since the page was loaded.
    if (site.access === "member") void this.#recheck(product, "content")
    if (this.#unsaved !== undefined) void this.#save()
    return this.#select(product)
  }

  reload(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site || site.access === "ended" || site.access === "denied") return notOpen()
    if (site.access !== "checking") {
      this.#deps.views.reload(product)
    } else if (this.#kept.has(product)) {
      this.#change(product, { load: "loading" })
      void this.#admit(product, () => this.#openView(product), () => this.#end(product))
    } else {
      // Nobody is confirmed yet, so the product decides again whether it opens its sign-in.
      this.#startCheck(product)
      this.#change(product, { load: "loading" })
      this.#openView(product)
    }
    return { ok: true, value: site }
  }

  /** The way out of a page that keeps failing. */
  home(product: string): Result<Site> {
    const site = this.#sites.get(product)
    // An unconfirmed product starts with its first page anyway.
    if (!site || site.access === "ended" || site.access === "denied" || site.access === "checking") return this.reload(product)
    this.#deps.views.home(product)
    return { ok: true, value: site }
  }

  place(bounds: Bounds | undefined): void {
    this.#deps.views.place(bounds)
  }

  #select(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site) return notOpen()
    this.#active = product
    this.#announce()
    return { ok: true, value: site }
  }

  #openView(product: string): void {
    this.#deps.views.open(product, change => this.#follow(product, change))
  }

  /** Goes on only after the product itself answered that it admits the member. */
  async #admit(product: string, proceed: () => void, signedOut: () => void, status?: number): Promise<void> {
    const standing = await this.#ask(product)
    switch (standing) {
      case undefined:
        return
      case "unknown":
        this.#fail(product, status)
        return
      case "signedIn":
        proceed()
        return
      case "signedOut":
        signedOut()
        return
      case "refused":
        this.#deny(product)
    }
  }

  /** Asks again about a page that the member may see. A lost connection takes nothing away. */
  async #recheck(product: string, shown: "content" | "public"): Promise<void> {
    const standing = await this.#ask(product)
    // Anyone may read a public page, also with an account that has no organisation yet.
    if (standing === "refused" && this.#sites.get(product)?.access !== "signIn") this.#deny(product)
    if (standing !== "signedOut") return
    // After signing out on the site the member may stay on a page that anyone can read.
    if (shown === "public") this.#change(product, { access: "signIn" })
    else this.#end(product)
  }

  /** Nothing comes back when a later check, or the end of the view, made the answer worthless. */
  async #ask(product: string): Promise<Standing | "unknown" | undefined> {
    const check = this.#startCheck(product)
    const standing = await this.#deps.memberships.read(product).catch((error: unknown) => {
      this.#deps.listener.failed(product, "checking", error)
      return "unknown" as const
    })
    return this.#checks.get(product) === check ? standing : undefined
  }

  #startCheck(product: string): number {
    const check = (this.#checks.get(product) ?? 0) + 1
    this.#checks.set(product, check)
    return check
  }

  #follow(product: string, { load, refused, landing, status, away }: ViewChange): void {
    const site = this.#sites.get(product)
    if (!site) throw new Error(`${product} reported a page without a tab`)
    // The error of a page that opened all the same is on that page.
    const problem = load === "failed" ? { ...(status !== undefined && { status }), ...(away && { away }) } : {}
    this.#sites.set(product, { product, access: site.access, load, ...(refused && { refused }), ...problem })
    if (landing) this.#land(product, site.access, landing, status)
    else this.#announce()
  }

  #land(product: string, access: Site["access"], landing: Landing, status: number | undefined): void {
    // Whatever is still being asked was about the page before this one.
    this.#startCheck(product)
    const restoring = access === "checking" && this.#kept.has(product)
    // Pages other than the content may be seen while nobody is confirmed.
    const open = access === "checking" ? "signIn" : access
    switch (landing) {
      case "content":
        if (access === "member") {
          this.#announce()
          void this.#recheck(product, "content")
          return
        }
        // The site may still open for an account that was removed, so its page waits for the product's answer.
        this.#change(product, { access: "checking" })
        void this.#admit(product, () => this.#welcome(product), () => {
          if (restoring) this.#end(product)
          // The product answered a stranger with an error in place of its sign-in. No session ended.
          else if (status !== undefined) this.#fail(product, status)
          else this.#change(product, { access: "signIn" })
        }, status)
        return
      case "public":
        this.#change(product, { access: open })
        void this.#recheck(product, "public")
        return
      case "signIn":
        if (restoring) this.#end(product)
        else this.#change(product, { access: "signIn" })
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

  /** The kept sign-in no longer works. The tab stays and offers a new one. */
  #end(product: string): void {
    this.#closeView(product)
    this.#change(product, { access: "ended", load: "ready" })
  }

  /** Takes the product's content away at once, with everything the site kept for the account. */
  #deny(product: string): void {
    this.#startCheck(product)
    this.#forgetting.set(product, this.#deps.views.forget(product).catch((error: unknown) => {
      this.#deps.listener.failed(product, "forgetting", error)
    }))
    if (this.#kept.delete(product)) void this.#save()
    if (this.#active === product) this.#active = undefined
    this.#change(product, { access: "denied", load: "ready" })
  }

  #closeView(product: string): void {
    this.#startCheck(product)
    this.#deps.views.close(product)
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
    const active = this.#active === undefined ? undefined : this.#sites.get(this.#active)
    const visible = active?.access === "member" || active?.access === "signIn"
    this.#deps.views.show(visible ? active.product : undefined)
    this.#deps.listener.publish(this.state)
  }
}

function notOpen(): Result<Site> {
  return refuse("invalid", "Sign in to that product first.", "signIn")
}

function refuse(code: Failure["code"], reason: string, recovery: Failure["recovery"]): Result<Site> {
  return { ok: false, error: { code, reason, recovery } }
}
