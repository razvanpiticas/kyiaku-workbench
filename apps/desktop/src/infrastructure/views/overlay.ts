import type { MarkStyleName } from "@workbench/contracts"
import { landingOf, recordPage } from "@workbench/products"
import type { WebContents } from "electron"
import { z } from "zod"

import type { Named, PageMarks } from "../../application/page-driver.ts"
import type { RecordMarks, RecordPage, Sight } from "../../application/reveal-change.ts"
import { installMarkScript, type AgentMark, type MarkScript } from "./mark-script.ts"
import { createPageFinder } from "./page-finder.ts"
import { createPageGeometry } from "./page-geometry.ts"
import type { RealmViews, SitePage } from "./realm-view.ts"
import { SiteWorld } from "./site-world.ts"

/** Also `--line` of the window, whose half of the line meets this one. */
const COLOR = "#fa5d41"
const TIMEOUT_MS = 10_000
const NOTHING: Sight = { matches: 0 }

const reportSchema = z.strictObject({ matches: z.int().min(0), middle: z.number().optional() })

interface Followed {
  readonly entity: string
  readonly onSight: (sight: Sight) => void
  readonly onLeft: () => void
}

/**
 * Draws over the product sites: the outline of one record with the website's part of its line, and the marks of the
 * agents. It follows them through every page of their site.
 */
export class SiteOverlays implements RecordMarks, PageMarks {
  readonly #views: Pick<RealmViews, "page">
  readonly #failed: (error: unknown) => void
  readonly #drawings = new Map<WebContents, Drawing>()
  #followed: Drawing | undefined
  #joined = false
  #marks = 0

  constructor(views: Pick<RealmViews, "page">, failed: (error: unknown) => void) {
    this.#views = views
    this.#failed = failed
  }

  follow({ product, entity }: RecordPage, onSight: (sight: Sight) => void, onLeft: () => void): void {
    this.clear()
    this.#followed = this.#drawing(product)
    this.#followed.follow({ entity, onSight, onLeft }, this.#joined)
  }

  join(visible: boolean): void {
    this.#joined = visible
    this.#followed?.join(visible)
  }

  clear(): void {
    this.#followed?.unfollow()
    this.#followed = undefined
  }

  async add(product: string, session: string, { named, style }: { readonly named: Named, readonly style: MarkStyleName }, signal: AbortSignal): Promise<{ id: string, shown: boolean }> {
    this.#marks += 1
    const id = `m${this.#marks}`
    const shown = await this.#drawing(product).add({ id, named, style }, session, signal)
    return { id, shown }
  }

  async remove(session: string, id?: string): Promise<number> {
    const counts = await Promise.all([...this.#drawings.values()].map(drawing => drawing.remove(session, id)))
    return counts.reduce((sum, count) => sum + count, 0)
  }

  #drawing(product: string): Drawing {
    const page = this.#views.page(product)
    if (!page) throw new Error(`${product} has no open view`)
    const known = this.#drawings.get(page.contents)
    if (known) return known
    const drawing = new Drawing(page, this.#failed, () => this.#drawings.delete(page.contents))
    this.#drawings.set(page.contents, drawing)
    return drawing
  }
}

/** Everything that is drawn over the page of one tab. */
class Drawing {
  readonly #page: SitePage
  readonly #failed: (error: unknown) => void
  readonly #gone: () => void
  readonly #world: SiteWorld<MarkScript>
  #followed: { readonly record: Followed, readonly ended: AbortController } | undefined
  #joined = false
  #marks: (AgentMark & { readonly session: string })[] = []

  constructor(page: SitePage, failed: (error: unknown) => void, gone: () => void) {
    this.#page = page
    this.#failed = failed
    this.#gone = gone
    this.#world = new SiteWorld({
      connection: page.connection, name: "workbenchMark", install: installMarkScript, parts: [createPageFinder, createPageGeometry], values: [COLOR],
      report: message => this.#report(message),
    })
    const { contents } = page
    contents.on("did-navigate", this.#left)
    contents.on("did-navigate-in-page", this.#moved)
    contents.on("dom-ready", this.#opened)
    contents.once("destroyed", this.#left)
  }

  follow(record: Followed, joined: boolean): void {
    this.#followed = { record, ended: new AbortController() }
    this.#joined = joined
    this.#look(true)
    this.#moved()
  }

  join(visible: boolean): void {
    if (visible === this.#joined) return
    this.#joined = visible
    this.#use(signal => this.#world.run("join", [visible], signal))
  }

  /** Nothing that is still on its way counts for the next record, not even when it is the same one. */
  unfollow(): void {
    this.#followed?.ended.abort()
    this.#followed = undefined
    this.#use(signal => this.#world.run("stop", [], signal))
  }

  async add(mark: Omit<AgentMark, "path">, session: string, signal: AbortSignal): Promise<boolean> {
    this.#marks = [...this.#marks, { ...mark, session, path: new URL(this.#page.contents.getURL()).pathname }]
    return (await this.#world.run("marks", [this.#marks.map(withoutSession)], signal)).includes(mark.id)
  }

  async remove(session: string, id?: string): Promise<number> {
    const kept = this.#marks.filter(mark => mark.session !== session || (id !== undefined && mark.id !== id))
    const removed = this.#marks.length - kept.length
    if (removed === 0) return 0
    this.#marks = kept
    if (!this.#page.contents.isDestroyed()) await this.#world.run("marks", [kept.map(withoutSession)], AbortSignal.timeout(TIMEOUT_MS)).catch(this.#failed)
    this.#release()
    return removed
  }

  /** Only the same page of an agent's keeps its marks. The member's own reload takes them away. */
  readonly #left = () => {
    const { contents, guard } = this.#page
    const path = contents.isDestroyed() ? undefined : new URL(contents.getURL()).pathname
    this.#marks = guard.isAgentsPage ? this.#marks.filter(mark => mark.path === path) : []
    this.#followed?.record.onSight(NOTHING)
    if (contents.isDestroyed()) {
      this.#followed = undefined
      this.#marks = []
      this.#release()
    } else this.#moved()
  }
  /** The sites change the address without loading a page, and take parts out of it that name no record. */
  readonly #moved = () => {
    const { product, contents } = this.#page
    const followed = this.#followed?.record
    if (followed && recordPage([product], contents.getURL())?.entity !== followed.entity) followed.onLeft()
  }
  /** The same record may be on the page that the member opened next. It stays where the member scrolls to. */
  readonly #opened = () => {
    if (this.#followed) this.#look(false)
    if (this.#marks.length > 0) this.#use(signal => this.#world.run("marks", [this.#marks.map(withoutSession)], signal))
  }

  #look(scroll: boolean): void {
    const { product, contents } = this.#page
    const followed = this.#followed
    const address = contents.getURL()
    if (!followed || !URL.canParse(address) || landingOf(product, new URL(address)) !== "content") return
    this.#use(signal => this.#world.run("follow", [followed.record.entity, scroll, this.#joined], signal), followed.ended.signal)
  }

  #report(message: string): void {
    const followed = this.#followed
    if (!followed || followed.ended.signal.aborted) return
    const { middle, matches } = reportSchema.parse(JSON.parse(message))
    // The window counts in its own pixels, whatever size the site is shown at.
    followed.record.onSight({ matches, ...(middle !== undefined && { middle: middle * this.#page.contents.getZoomFactor() }) })
  }

  /** Lets go of the page once nothing is drawn on it. */
  #release(): void {
    if (this.#followed || this.#marks.length > 0) return
    const { contents } = this.#page
    contents.off("did-navigate", this.#left)
    contents.off("did-navigate-in-page", this.#moved)
    contents.off("dom-ready", this.#opened)
    contents.off("destroyed", this.#left)
    this.#world.release()
    this.#gone()
  }

  #use(work: (signal: AbortSignal) => Promise<unknown>, ended?: AbortSignal): void {
    const signal = AbortSignal.any([...ended ? [ended] : [], AbortSignal.timeout(TIMEOUT_MS)])
    work(signal).catch((error: unknown) => {
      // The next page gets its own try.
      if (!ended?.aborted && !this.#page.contents.isDestroyed()) this.#failed(error)
    }).finally(() => this.#release())
  }
}

function withoutSession({ session: _session, ...mark }: AgentMark & { readonly session: string }): AgentMark {
  return mark
}
