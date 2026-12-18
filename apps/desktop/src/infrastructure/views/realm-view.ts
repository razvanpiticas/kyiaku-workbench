import type { Bounds, Site } from "@workbench/contracts"
import { isSignIn, mayOpen, type ProductDescriptor } from "@workbench/products"
import { WebContentsView, type BrowserWindow, type Session } from "electron"

import type { SiteViews } from "../../application/realm-access.ts"

/** Chromium reports a navigation replaced by another one with this code. It isn't a failure. */
const ERR_ABORTED = -3

interface OpenView {
  readonly product: ProductDescriptor
  readonly view: WebContentsView
  /** False until the first page is there, and after a failed load, so the trusted window can explain. */
  hasPage: boolean
}

/** Product sites in separate sandboxed views. Nothing from Workbench runs inside them. */
export class RealmViews implements SiteViews {
  readonly #window: BrowserWindow
  readonly #products: readonly ProductDescriptor[]
  readonly #views = new Map<string, OpenView>()
  #shown: string | undefined
  #bounds: Bounds | undefined

  constructor(window: BrowserWindow, products: readonly ProductDescriptor[]) {
    this.#window = window
    this.#products = products
  }

  open(id: string, onChange: (change: Omit<Site, "product">) => void): void {
    const product = this.#products.find(candidate => candidate.id === id)
    if (!product) throw new Error(`Unknown product ${id}`)
    const view = new WebContentsView({
      webPreferences: {
        partition: `persist:${product.id}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    denyPermissions(view.webContents.session)
    const entry: OpenView = { product, view, hasPage: false }
    this.#views.set(id, entry)
    this.#follow(entry, onChange)
    view.setVisible(false)
    this.#window.contentView.addChildView(view)
    this.#load(entry)
  }

  reload(id: string): void {
    const entry = this.#views.get(id)
    if (!entry) throw new Error(`${id} has no open view`)
    if (entry.hasPage) entry.view.webContents.reload()
    else this.#load(entry)
  }

  show(id: string): void {
    this.#shown = id
    this.#arrange()
  }

  place(bounds: Bounds | undefined): void {
    this.#bounds = bounds
    this.#arrange()
  }

  #arrange(): void {
    for (const [id, { view, hasPage }] of this.#views) {
      const bounds = id === this.#shown && hasPage ? this.#bounds : undefined
      if (bounds) view.setBounds(bounds)
      view.setVisible(bounds !== undefined)
    }
  }

  #load({ product, view }: OpenView): void {
    // Failures arrive as did-fail-load, which also covers every later navigation.
    view.webContents.loadURL(product.home).catch(() => undefined)
  }

  #follow(entry: OpenView, onChange: (change: Omit<Site, "product">) => void): void {
    const { product, view: { webContents } } = entry
    const change = (load: Site["load"], refused?: Site["refused"]) => {
      entry.hasPage = load === "ready" || (load === "loading" && entry.hasPage)
      this.#arrange()
      onChange({ load, ...(refused && { refused }) })
    }
    // The page being opened counts too, because a sign-in button leaves the realm through a redirect.
    let page = new URL(product.home)
    const follow = (address: string) => {
      if (mayOpen(product, address)) page = new URL(address)
    }
    const refuse = (address: string) => {
      const { host } = new URL(address)
      change(entry.hasPage ? "ready" : "failed", { ...(host && { host }), signingIn: isSignIn(product, page) })
    }

    // Chromium finishes loading its own error page too, and that must not look like the site.
    let failed = false
    webContents.on("did-start-navigation", details => {
      if (!details.isMainFrame || details.isSameDocument) return
      failed = false
      follow(details.url)
      change("loading")
    })
    webContents.on("did-finish-load", () => {
      if (!failed) change("ready")
    })
    webContents.on("did-fail-load", (_event, code, _description, _address, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return
      failed = true
      change("failed")
    })
    webContents.on("render-process-gone", () => change("failed"))
    webContents.on("will-navigate", details => {
      if (mayOpen(product, details.url)) return
      details.preventDefault()
      refuse(details.url)
    })
    webContents.on("will-redirect", details => {
      if (!details.isMainFrame) return
      follow(details.url)
      if (mayOpen(product, details.url)) return
      details.preventDefault()
      refuse(details.url)
    })
    webContents.setWindowOpenHandler(({ url }) => {
      if (mayOpen(product, url)) webContents.loadURL(url).catch(() => undefined)
      else refuse(url)
      return { action: "deny" }
    })
  }
}

function denyPermissions(session: Session): void {
  session.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))
  session.setPermissionCheckHandler(() => false)
  session.setDevicePermissionHandler(() => false)
}
