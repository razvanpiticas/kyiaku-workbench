import { landingOf, recordPage } from "@workbench/products"
import { z } from "zod"

import type { RecordMarks, RecordPage, Sight } from "../../application/reveal-change.ts"
import { installMarkScript, type MarkScript } from "./mark-script.ts"
import type { RealmViews, SitePage } from "./realm-view.ts"
import { SiteWorld } from "./site-world.ts"

/** Also `--line` of the window, whose half of the line meets this one. */
const COLOR = "#fa5d41"
const TIMEOUT_MS = 10_000
const NOTHING: Sight = { matches: 0 }

const reportSchema = z.strictObject({ matches: z.int().min(0), middle: z.number().optional() })

/** Draws the outline of one record and the website's part of its line, and follows both through every page of that site. */
export class RecordOverlay implements RecordMarks {
  readonly #views: Pick<RealmViews, "page">
  readonly #failed: (error: unknown) => void
  #followed: FollowedRecord | undefined
  #joined = false

  constructor(views: Pick<RealmViews, "page">, failed: (error: unknown) => void) {
    this.#views = views
    this.#failed = failed
  }

  follow({ product, entity }: RecordPage, onSight: (sight: Sight) => void, onLeft: () => void): void {
    this.clear()
    const page = this.#views.page(product)
    if (!page) throw new Error(`${product} has no open view`)
    this.#followed = new FollowedRecord({ page, entity, joined: this.#joined, onSight, onLeft, failed: this.#failed })
  }

  join(visible: boolean): void {
    this.#joined = visible
    this.#followed?.join(visible)
  }

  clear(): void {
    this.#followed?.end()
    this.#followed = undefined
  }
}

interface FollowedOptions {
  readonly page: SitePage
  readonly entity: string
  readonly joined: boolean
  readonly onSight: (sight: Sight) => void
  readonly onLeft: () => void
  readonly failed: (error: unknown) => void
}

class FollowedRecord {
  readonly #options: FollowedOptions
  readonly #world: SiteWorld<MarkScript>
  readonly #ended = new AbortController()
  #joined: boolean

  constructor(options: FollowedOptions) {
    this.#options = options
    this.#joined = options.joined
    const { connection, contents } = options.page
    this.#world = new SiteWorld({ connection, name: "workbenchMark", install: installMarkScript, report: message => this.#report(message) })
    contents.on("did-navigate", this.#left)
    contents.on("did-navigate-in-page", this.#moved)
    contents.on("dom-ready", this.#opened)
    contents.once("destroyed", this.#left)
    this.#look(true)
    this.#moved()
  }

  join(visible: boolean): void {
    if (visible === this.#joined) return
    this.#joined = visible
    this.#use(signal => this.#world.run("join", [visible], signal))
  }

  end(): void {
    const { contents } = this.#options.page
    contents.off("did-navigate", this.#left)
    contents.off("did-navigate-in-page", this.#moved)
    contents.off("dom-ready", this.#opened)
    contents.off("destroyed", this.#left)
    // Nothing that is still on its way counts for the next record, not even when it is the same one.
    this.#ended.abort()
    const release = () => this.#world.release()
    if (contents.isDestroyed()) release()
    // A page that is already gone took the drawing with it.
    else this.#world.run("stop", [], AbortSignal.timeout(TIMEOUT_MS)).then(release, release)
  }

  readonly #left = () => {
    this.#options.onSight(NOTHING)
    if (!this.#options.page.contents.isDestroyed()) this.#moved()
  }
  /** The sites change the address without loading a page, and take parts out of it that name no record. */
  readonly #moved = () => {
    const { page: { product, contents }, entity, onLeft } = this.#options
    if (recordPage([product], contents.getURL())?.entity !== entity) onLeft()
  }
  /** The same record may be on the page that the member opened next. It stays where the member scrolls to. */
  readonly #opened = () => this.#look(false)

  #look(scroll: boolean): void {
    const { page: { product, contents }, entity } = this.#options
    const address = contents.getURL()
    if (!URL.canParse(address) || landingOf(product, new URL(address)) !== "content") return
    this.#use(signal => this.#world.run("follow", [entity, scroll, this.#joined, COLOR], signal))
  }

  #report(message: string): void {
    if (this.#ended.signal.aborted) return
    const { middle, matches } = reportSchema.parse(JSON.parse(message))
    // The window counts in its own pixels, whatever size the site is shown at.
    this.#options.onSight({ matches, ...(middle !== undefined && { middle: middle * this.#options.page.contents.getZoomFactor() }) })
  }

  #use(work: (signal: AbortSignal) => Promise<unknown>): void {
    const signal = AbortSignal.any([this.#ended.signal, AbortSignal.timeout(TIMEOUT_MS)])
    work(signal).catch((error: unknown) => {
      // The next page gets its own try.
      if (!this.#ended.signal.aborted && !this.#options.page.contents.isDestroyed()) this.#options.failed(error)
    })
  }
}
