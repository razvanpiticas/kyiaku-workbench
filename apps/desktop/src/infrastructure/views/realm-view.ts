import { TAB_KEY, type Bounds, type TabKey } from "@workbench/contracts"
import { canStayAt, isSignIn, landingOf, mayOpen, providerOf, type ProductDescriptor } from "@workbench/products"
import { session, WebContentsView, type BrowserWindow, type WebContents } from "electron"

import type { Actor, SiteViews, Staleness, Start, ViewChange } from "../../application/realm-access.ts"
import { onTabKey } from "../tab-keys.ts"
import { RequestGuard } from "./request-guard.ts"
import { SiteConnection } from "./site-connection.ts"
import { SiteFullscreen } from "./site-fullscreen.ts"
import { askSite, moveWithin } from "./site-navigation.ts"
import { limitPermissions } from "./site-permissions.ts"
import { partitionOf } from "./site-session.ts"

/** Chromium reports a navigation replaced by another one with this code. It isn't a failure. */
const ERR_ABORTED = -3
/** Statuses from here on mean that the server refused or failed. The page that comes with one may be the product's own. */
const ERROR = 400
/** Statuses from here on mean that the server failed. Its page, if it sent one, isn't the product's. */
const SERVER_ERROR = 500
/** A page that shows nothing by then counts as interrupted. */
const PAGE_WAIT_MS = 30_000
/** The site's own navigation has this long before the page is loaded anew. */
const MOVE_WAIT_MS = 10_000

type Listener = (change: ViewChange) => void

interface OpenView {
  readonly product: ProductDescriptor
  readonly view: WebContentsView
  readonly guard: RequestGuard
  readonly connection: SiteConnection
  /** The last page of the product that was asked for, so a reload can ask again for one that never came. */
  page: URL
  /** False until the first page is there, and after a failed load, so the trusted window can explain. */
  hasPage: boolean
  /** Runs while a page is awaited. */
  wait: NodeJS.Timeout | undefined
  /** Hears every change of the page, for the realm. */
  report: Listener
  /** Why the page may show what is no longer so: a product tool changed the product, or another account signed in. */
  stale: Staleness | undefined
  /** Counts the documents that began to load, so that what was asked of one doesn't count for the next. */
  documents: number
  /**
   * Set while the site is asked to go to a page with the navigation contract. Stops the wait when the site went elsewhere.
   * `at` is the path it is on meanwhile.
   */
  asking: { readonly from: URL, readonly to: URL, at: string, readonly stop: AbortController } | undefined
  /** Reports the page on screen as ready, the way a page that the site opened by itself is. */
  land: (address: string) => void
  /** Counts the pages asked for, so that only the latest one counts. */
  turn: number
  /** Set while the site moves to another of its pages by itself. Loads it anew when that takes too long. */
  moving: NodeJS.Timeout | undefined
}

export interface SitePage {
  readonly product: ProductDescriptor
  readonly contents: WebContents
  readonly guard: RequestGuard
  readonly connection: SiteConnection
}

/** What the pages of one product get of this computer: a preload, and somebody who answers it. */
export interface SiteLink {
  /** The file of the preload. It runs sandboxed, in a world of its own. */
  readonly preload: string
  /** Command line switches of the view's process, which the preload can read. */
  readonly switches: readonly string[]
  /** Listens to a view that just opened. */
  attach(contents: WebContents): void
}

/** Product sites in separate sandboxed views. Nothing from Workbench runs inside them, except the link of a product that has one. */
export class RealmViews implements SiteViews {
  readonly #window: BrowserWindow
  readonly #products: readonly ProductDescriptor[]
  readonly #views = new Map<string, OpenView>()
  readonly #onKey: (key: TabKey) => void
  readonly #links: ReadonlyMap<string, SiteLink>
  readonly #fullscreen: SiteFullscreen
  #shown: string | undefined
  #bounds: Bounds | undefined
  #isGone = false

  /** `onKey` hears the keys of the console's tabs while a site has the keyboard, and F6 there. `links` are by product. */
  constructor(window: BrowserWindow, products: readonly ProductDescriptor[], onKey: (key: TabKey) => void, links: ReadonlyMap<string, SiteLink>) {
    this.#window = window
    this.#products = products
    this.#onKey = onKey
    this.#links = links
    this.#fullscreen = new SiteFullscreen(window, () => this.#arrange())
  }

  open(id: string, start: Start, onChange: Listener, onHeld: (held: boolean) => void): void {
    const product = this.#products.find(candidate => candidate.id === id)
    if (!product) throw new Error(`Unknown product ${id}`)
    // An answer of the product can come after the window closed.
    if (this.#isGone) return
    this.close(id)
    const link = this.#links.get(product.id)
    const view = new WebContentsView({
      webPreferences: {
        partition: partitionOf(product.id),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        ...link && { preload: link.preload, additionalArguments: [...link.switches] },
      },
    })
    link?.attach(view.webContents)
    limitPermissions(view.webContents.session, product)
    this.#fullscreen.follow(view.webContents)
    onTabKey(view.webContents, this.#onKey)
    giveBackOnF6(this.#window, view.webContents, () => this.#onKey(TAB_KEY.leaveSite))
    const hold = (held: boolean) => {
      // The site's own background work can outlive its view.
      if (this.#views.get(id)?.guard === guard) onHeld(held)
    }
    const guard = new RequestGuard(product, view.webContents, hold)
    const entry: OpenView = {
      product, view, guard, connection: new SiteConnection(view.webContents), page: new URL(product[start]), hasPage: false, wait: undefined,
      report: onChange, stale: undefined, documents: 0, asking: undefined, land: () => undefined, turn: 0, moving: undefined,
    }
    this.#views.set(id, entry)
    this.#follow(entry, onChange)
    onMove(view.webContents, () => hold(false))
    view.setVisible(false)
    this.#window.contentView.addChildView(view)
    load(entry)
  }

  close(id: string): void {
    const entry = this.#views.get(id)
    if (!entry) return
    this.#window.contentView.removeChildView(entry.view)
    this.#end(id, entry)
  }

  /** The window is gone. The pages of its sites would go on without it as long as the program runs. */
  dispose(): void {
    this.#isGone = true
    for (const [id, entry] of this.#views) this.#end(id, entry)
  }

  #end(id: string, { wait, moving, view: { webContents } }: OpenView): void {
    this.#views.delete(id)
    clearTimeout(wait)
    clearTimeout(moving)
    webContents.close()
  }

  async forget(id: string): Promise<void> {
    this.close(id)
    const realm = session.fromPartition(partitionOf(id))
    await realm.clearData()
    await realm.cookies.flushStore()
  }

  reload(id: string): void {
    const entry = this.#views.get(id)
    if (!entry) throw new Error(`${id} has no open view`)
    const { product, hasPage, guard, view: { webContents } } = entry
    guard.memberOpens()
    // A page that answered a form, like a refused password, can't be asked for again. Chromium would wait for a
    // confirmation that Electron never shows.
    if (hasPage && !isSignIn(product, new URL(webContents.getURL()))) webContents.reload()
    else load(entry)
  }

  begin(id: string, start: Start): void {
    const entry = this.#views.get(id)
    if (!entry) throw new Error(`${id} has no open view`)
    entry.guard.memberOpens()
    entry.page = new URL(entry.product[start])
    load(entry)
  }

  visit(id: string, address: string, by: Actor, keep: boolean): void {
    const entry = this.#views.get(id)
    if (!entry) throw new Error(`${id} has no open view`)
    if (by === "agent") entry.guard.agentOpens()
    else entry.guard.memberOpens()
    const [from, to] = [new URL(entry.view.webContents.getURL()), new URL(address)]
    entry.page = to
    entry.turn += 1
    const isLoaded = entry.hasPage && !entry.view.webContents.isLoadingMainFrame()
    if (keep && isLoaded && entry.stale === undefined && canStayAt(entry.product, from, to)) {
      entry.report({ load: "ready" })
      return
    }
    const isContent = (url: URL) => landingOf(entry.product, url) === "content"
    // What another account's page showed goes away with its document. Loading the address on screen asks the site for it
    // anew, which a site of the contract does without a document after a product tool changed something.
    const isWithin = isLoaded && entry.stale !== "account" && isContent(from) && isContent(to)
    if (isWithin && (from.href !== to.href || entry.stale === "changed")) void this.#ask(entry, from, to)
    else load(entry)
  }

  outdated(id: string, why: Staleness): void {
    const entry = this.#views.get(id)
    // Another account's page loads anew whatever else happened.
    if (entry && entry.stale !== "account") entry.stale = why
  }

  /**
   * Asks a site that publishes the navigation contract to go to the page, and to fetch its data again when a product tool
   * changed the product. A site without it, or one that refused or didn't answer, gets its router and then a new document.
   */
  async #ask(entry: OpenView, from: URL, to: URL): Promise<void> {
    const { turn, documents, connection, view: { webContents } } = entry
    const changed = entry.stale === "changed"
    const isSame = from.href === to.href
    const isCurrent = () => entry.turn === turn && entry.documents === documents && this.#views.get(entry.product.id) === entry
    const signal = AbortSignal.timeout(MOVE_WAIT_MS * 2)
    const asking = { from, to, at: from.pathname, stop: new AbortController() }
    entry.asking = asking
    const answer = isSame ? "ok" : await askSite(connection, { navigate: to }, AbortSignal.any([signal, asking.stop.signal]))
    if (entry.asking === asking) entry.asking = undefined
    // A page that sends the site on to another address never shows the one asked for, and is answered false only after
    // 10 seconds. The site moved all the same.
    const moved = asking.stop.signal.aborted ? "ok" : answer
    if (!isCurrent()) return
    if (moved === "ok") {
      const refreshed = changed ? await askSite(connection, { refresh: true }, signal) : "ok"
      if (!isCurrent()) return
      // A page that isn't the member's content, such as the sign-in, reported itself as it came.
      if (landingOf(entry.product, new URL(webContents.getURL())) !== "content") return
      if (refreshed === "ok") {
        entry.stale = undefined
        entry.land(webContents.getURL())
        return
      }
    }
    // The router brings no new data, and a refused refresh asks for a whole new page.
    if (changed || moved === "ok") load(entry)
    else await this.#move(entry, to)
  }

  /** Lets the site's router go to one of its pages without loading a document, and loads it when the router can't. */
  async #move(entry: OpenView, to: URL): Promise<void> {
    const { turn } = entry
    clearTimeout(entry.moving)
    entry.moving = setTimeout(() => {
      entry.moving = undefined
      if (entry.turn === turn) load(entry)
    }, MOVE_WAIT_MS)
    const moves = await moveWithin(entry.connection, entry, to, AbortSignal.timeout(MOVE_WAIT_MS))
    if (moves || entry.turn !== turn || this.#views.get(entry.product.id) !== entry) return
    clearTimeout(entry.moving)
    entry.moving = undefined
    load(entry)
  }

  /** The open page of a product, for the tools that work on it. */
  page(id: string): SitePage | undefined {
    const entry = this.#views.get(id)
    return entry && { product: entry.product, contents: entry.view.webContents, guard: entry.guard, connection: entry.connection }
  }

  focus(id: string): void {
    this.#views.get(id)?.view.webContents.focus()
  }

  keepsWork(id: string): boolean {
    const entry = this.#views.get(id)
    return entry !== undefined && entry.hasPage && entry.product.videos?.isProjectPage(new URL(entry.view.webContents.getURL())) === true
  }

  show(id: string | undefined): void {
    this.#shown = id
    this.#fullscreen.show(id === undefined ? undefined : this.#views.get(id)?.view.webContents)
    this.#arrange()
  }

  place(bounds: Bounds | undefined): void {
    this.#bounds = bounds
    this.#arrange()
  }

  #arrange(): void {
    for (const [id, { view, hasPage }] of this.#views) {
      const bounds = id === this.#shown && hasPage ? this.#fullscreen.boundsOf(view.webContents) ?? this.#bounds : undefined
      if (bounds) view.setBounds(bounds)
      view.setVisible(bounds !== undefined)
    }
  }

  #follow(entry: OpenView, onChange: Listener): void {
    const { product, view: { webContents } } = entry
    const change = (next: ViewChange) => {
      // Closing a view ends its navigation, and nobody waits for that any more.
      if (this.#views.get(product.id) !== entry) return
      if (next.load !== "loading") clearTimeout(entry.wait)
      entry.hasPage = next.load === "ready" || (next.load === "loading" && entry.hasPage)
      this.#arrange()
      onChange(next)
    }
    entry.report = change
    // The page being opened counts too, because a sign-in button leaves the realm through a redirect.
    const follow = (address: string) => {
      if (mayOpen(product, address)) entry.page = new URL(address)
    }
    // True from the start of a navigation until it brought a page, became a download, failed or was refused.
    let awaiting = false
    /** The address of the document that is on its way, and of the one it overtook, which may still come first. */
    let coming: string | undefined
    let overtaken: string | undefined
    /** The page on screen was complete while a newer one was on its way, so it doesn't count unless that one never comes. */
    let passed = false
    const refuse = (address: string) => {
      awaiting = false
      coming = undefined
      const name = providerOf(product, address) ?? new URL(address).host
      const refused = { ...(name && { name }), signingIn: isSignIn(product, entry.page) }
      change({ load: entry.hasPage ? "ready" : "failed", refused })
    }
    // Chromium finishes loading its own error page too, and that must not look like the site.
    let failed = false
    const fail = (status?: number) => {
      failed = true
      awaiting = false
      coming = undefined
      change({ load: "failed", away: isAway(entry), ...(status !== undefined && { status }) })
    }
    /** The error that came with the page on screen. */
    let status: number | undefined
    const land = (address: string) => {
      const landing = landingOf(product, new URL(address))
      if (landing === "passing") {
        // The site is still working out where the member belongs, unless that step itself was refused.
        if (status !== undefined) fail(status)
        return
      }
      if (landing === "content") void webContents.session.cookies.flushStore()
      change({ load: "ready", landing, ...(status !== undefined && { status }) })
    }

    entry.land = land

    webContents.on("did-start-navigation", details => {
      if (!details.isMainFrame || details.isSameDocument) return
      entry.documents += 1
      clearTimeout(entry.moving)
      entry.moving = undefined
      failed = false
      status = undefined
      awaiting = true
      passed = false
      overtaken = coming
      coming = details.url
      follow(details.url)
      const { asking, turn } = entry
      // Fuseki loads its page anew a moment after it fetched its data again. The page it is asked for meanwhile would go
      // with the old document, so it is loaded instead.
      if (asking?.from.href === details.url) {
        asking.stop.abort()
        entry.asking = undefined
        entry.page = asking.to
        // Not from inside this event, where Chromium still sets up the navigation that ends by it.
        setImmediate(() => {
          if (entry.turn === turn && this.#views.get(product.id) === entry) load(entry)
        })
      }
      clearTimeout(entry.wait)
      entry.wait = setTimeout(() => {
        fail()
        webContents.stop()
      }, PAGE_WAIT_MS)
      change({ load: "loading" })
    })
    // Electron asks nobody and keeps the page, and no navigation ever starts.
    webContents.on("will-prevent-unload", () => {
      entry.page = new URL(webContents.getURL())
      change({ load: "ready", stayed: true })
    })
    webContents.on("did-navigate", (_event, address, code) => {
      const isLate = address === overtaken && address !== coming
      overtaken = undefined
      if (isLate) return
      coming = undefined
      entry.stale = undefined
      if (code < ERROR) return
      status = code
      if (code < SERVER_ERROR) return
      fail(code)
      webContents.stop()
    })
    webContents.on("dom-ready", () => {
      if (coming !== undefined) {
        passed = true
        return
      }
      awaiting = false
      if (!failed) land(webContents.getURL())
    })
    webContents.on("did-navigate-in-page", (_event, address, isMainFrame) => {
      if (!isMainFrame || failed) return
      const from = landingOf(product, entry.page)
      follow(address)
      status = undefined
      if (entry.asking) {
        const { pathname } = new URL(address)
        // The sites write the address of a page they just loaded once more, which takes them nowhere.
        if (pathname !== entry.asking.at && pathname !== entry.asking.to.pathname) entry.asking.stop.abort()
        entry.asking.at = pathname
      }
      // The site went to the page that was asked for, without loading a document.
      const moved = entry.moving !== undefined
      clearTimeout(entry.moving)
      entry.moving = undefined
      if (moved || landingOf(product, entry.page) !== from) land(address)
    })
    webContents.on("did-fail-load", (_event, code, _description, _address, isMainFrame) => {
      if (isMainFrame && code !== ERR_ABORTED) fail()
    })
    webContents.on("did-stop-loading", () => {
      // A download ends the navigation without a word and leaves the page that was there.
      if (!awaiting || webContents.isLoadingMainFrame()) return
      awaiting = false
      coming = undefined
      if (passed && !failed) land(webContents.getURL())
      else change({ load: entry.hasPage ? "ready" : "failed" })
    })
    webContents.on("render-process-gone", () => fail())
    webContents.on("will-navigate", details => {
      if (mayOpen(product, details.url) && providerOf(product, details.url) === undefined) return
      details.preventDefault()
      refuse(details.url)
    })
    webContents.on("will-redirect", details => {
      if (!details.isMainFrame) return
      coming = details.url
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

/** Runs when the site goes on to another page without loading one. A new query may only be a filter of the same page. */
/** F6 moves the keyboard between the parts of a window, so in a site it goes back to the window's own controls. */
function giveBackOnF6(window: BrowserWindow, site: WebContents, left: () => void): void {
  site.on("before-input-event", (event, { type, key }) => {
    if (key !== "F6") return
    event.preventDefault()
    if (type !== "keyDown") return
    window.webContents.focus()
    left()
  })
}

function onMove(contents: WebContents, moved: () => void): void {
  let path = ""
  contents.on("did-navigate", (_event, address) => { path = new URL(address).pathname })
  contents.on("did-navigate-in-page", (_event, address, isMainFrame) => {
    if (!isMainFrame) return
    const { pathname } = new URL(address)
    if (pathname === path) return
    path = pathname
    moved()
  })
}

/** True when the site begins with another page than the one that was asked for. A sign-in starts over anyway. */
function isAway({ product, page }: OpenView): boolean {
  const landing = landingOf(product, page)
  return landing !== "signIn" && landing !== "passing" && ![product.home, product.landing].some(start => new URL(start).href === page.href)
}

function load({ product, page, view }: OpenView): void {
  // A step of a sign-in can't be repeated, so a sign-in starts over.
  const address = isSignIn(product, page) ? product.home : page.href
  // Failures arrive as did-fail-load, which also covers every later navigation.
  view.webContents.loadURL(address).catch(() => undefined)
}
