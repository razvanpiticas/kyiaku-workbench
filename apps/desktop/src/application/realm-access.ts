import type { Bounds, Failure, Product, Result, Site } from "@workbench/contracts"

export interface SiteViews {
  /** Opens the product's own page in its isolated view and reports every change of state. */
  open(product: string, onChange: (change: Omit<Site, "product">) => void): void
  reload(product: string): void
  show(product: string): void
  place(bounds: Bounds | undefined): void
}

interface RealmState {
  readonly open: Site[]
  readonly active: string | undefined
}

/** Keeps the website tabs the member opened. */
export class RealmAccess {
  readonly products: readonly Product[]
  readonly #views: SiteViews
  readonly #publish: (state: RealmState) => void
  readonly #sites = new Map<string, Site>()
  #active: string | undefined

  constructor(products: readonly Product[], views: SiteViews, publish: (state: RealmState) => void) {
    this.products = products
    this.#views = views
    this.#publish = publish
  }

  get state(): RealmState {
    const open = this.products.flatMap(({ id }) => this.#sites.get(id) ?? [])
    return { open, active: this.#active }
  }

  /** Shows the product's own sign-in, or its first page when the member is already signed in. */
  signIn(product: string): Result<Site> {
    if (!this.products.some(({ id }) => id === product)) return refuse("unsupported", "That product isn't registered.", "instructions")
    if (!this.#sites.has(product)) {
      this.#sites.set(product, { product, load: "loading" })
      this.#views.open(product, change => {
        this.#sites.set(product, { product, ...change })
        this.#publish(this.state)
      })
    }
    return this.#select(product)
  }

  open(product: string): Result<Site> {
    return this.#select(product)
  }

  reload(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site) return notOpen()
    this.#views.reload(product)
    return { ok: true, value: site }
  }

  place(bounds: Bounds | undefined): void {
    this.#views.place(bounds)
  }

  #select(product: string): Result<Site> {
    const site = this.#sites.get(product)
    if (!site) return notOpen()
    this.#active = product
    this.#views.show(product)
    this.#publish(this.state)
    return { ok: true, value: site }
  }
}

function notOpen(): Result<Site> {
  return refuse("invalid", "Sign in to that product first.", "signIn")
}

function refuse(code: Failure["code"], reason: string, recovery: Failure["recovery"]): Result<Site> {
  return { ok: false, error: { code, reason, recovery } }
}
