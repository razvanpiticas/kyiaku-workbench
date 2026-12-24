import { unlessAborted } from "@workbench/agents"
import type { PageKey } from "@workbench/contracts"
import { isOpenToAgents } from "@workbench/products"
import type { WebContents } from "electron"

import type {
  ControlProblem, Named, PageDriver, PageDrivers, PageImage, PageText, PageView, PictureProblem, Target,
} from "../../application/page-driver.ts"
import { createPageFinder } from "./page-finder.ts"
import { installPageScript, type PageScript, type ScreenLimits } from "./page-script.ts"
import type { RealmViews, SitePage } from "./realm-view.ts"
import { keepAwake } from "./site-wakefulness.ts"
import { SiteWorld } from "./site-world.ts"

/** Anything else is a raw answer of the site's server, which may hold the member's access. */
const PAGE_TYPE = "text/html"
/** Still shows small text in a picture that would be too large without loss. */
const JPEG_QUALITY = 85
/** An agent hears about a page that still waits for the site after this long. */
const REST_MS = 3000

/** What Chromium needs to know about each key that an agent can press. */
const KEYS: Readonly<Record<PageKey, { readonly code: number, readonly text?: string }>> = {
  Enter: { code: 13, text: "\r" }, Escape: { code: 27 }, Tab: { code: 9 }, Backspace: { code: 8 }, Delete: { code: 46 },
  ArrowUp: { code: 38 }, ArrowDown: { code: 40 }, ArrowLeft: { code: 37 }, ArrowRight: { code: 39 },
  Home: { code: 36 }, End: { code: 35 }, PageUp: { code: 33 }, PageDown: { code: 34 },
}

/** Uses the pages of the product tabs through Chromium's own debugger. It opens no port, and agents see none of its commands. */
export class SiteDebuggers {
  readonly #views: RealmViews
  readonly #open = new Map<WebContents, SiteDebugger>()
  #users = 0
  #readings = 0

  constructor(views: RealmViews) {
    this.#views = views
  }

  /** The pages for one more session. Once the last one released them, they go back to the member alone. */
  use(): PageDrivers {
    this.#users += 1
    return {
      open: product => this.#driver(product),
      nextReading: () => ++this.#readings,
      release: () => {
        this.#users -= 1
        if (this.#users === 0) this.#release()
      },
    }
  }

  #driver(product: string): PageDriver {
    const page = this.#views.page(product)
    if (!page) throw new Error(`${product} has no open view`)
    const { contents } = page
    const existing = this.#open.get(contents)
    if (existing) return existing
    const driver = new SiteDebugger(page)
    this.#open.set(contents, driver)
    contents.once("destroyed", () => this.#open.delete(contents))
    return driver
  }

  #release(): void {
    for (const driver of this.#open.values()) driver.release()
    this.#open.clear()
  }
}

class SiteDebugger implements PageDriver {
  readonly #page: SitePage
  readonly #contents: WebContents
  readonly #world: SiteWorld<PageScript>
  readonly #rest: () => void

  constructor(page: SitePage) {
    this.#page = page
    this.#contents = page.contents
    this.#world = new SiteWorld({ connection: page.connection, name: "workbenchPage", install: installPageScript, parts: [createPageFinder] })
    // A window behind another one stops drawing, and a page that isn't drawn ignores the mouse.
    this.#rest = keepAwake(this.#contents)
  }

  release(): void {
    this.#rest()
    this.#world.release()
  }

  get isBusy(): boolean {
    return this.#page.guard.isBusy
  }

  async document(signal: AbortSignal): Promise<string | undefined> {
    const { loader, url, mimeType } = await this.#world.frame(signal)
    const address = new URL(url)
    if (mimeType !== PAGE_TYPE || !isOpenToAgents(this.#page.product, address)) return undefined
    // A site may keep its document and its controls for another record, and then only the address changes.
    return `${loader} ${address.href}`
  }

  view(signal: AbortSignal): Promise<PageView> {
    return this.#world.run("position", [], signal)
  }

  read(reading: number, limits: ScreenLimits, signal: AbortSignal): Promise<PageText> {
    return this.#world.run("read", [reading, limits], signal)
  }

  async capture(maxBytes: number, signal: AbortSignal): Promise<PageImage | PictureProblem> {
    const before = await this.#world.run("unfit", [], signal)
    if (before) return before
    const { width } = await this.view(signal)
    const image = (await unlessAborted(this.#contents.capturePage(), signal)).resize({ width })
    // A field may have appeared while the picture was taken.
    const after = await this.#world.run("unfit", [], signal)
    if (after) return after
    const png = image.toPNG()
    if (png.length <= maxBytes) return { mimeType: "image/png", data: png.toString("base64") }
    const jpeg = image.toJPEG(JPEG_QUALITY)
    return jpeg.length <= maxBytes ? { mimeType: "image/jpeg", data: jpeg.toString("base64") } : "tooLarge"
  }

  async click(target: Target, signal: AbortSignal): Promise<ControlProblem | "done"> {
    const spot = await this.#world.run("aim", [target], signal)
    if (typeof spot === "string") return spot
    await this.#page.guard.act(async () => {
      await this.#send("Input.dispatchMouseEvent", { type: "mouseMoved", ...spot }, signal)
      for (const type of ["mousePressed", "mouseReleased"]) {
        await this.#send("Input.dispatchMouseEvent", { type, ...spot, button: "left", clickCount: 1 }, signal)
      }
    })
    return "done"
  }

  type(target: Target, text: string, signal: AbortSignal): Promise<ControlProblem | "done"> {
    return this.#page.guard.act(() => this.#world.run("type", [target, text], signal))
  }

  async press(key: PageKey, signal: AbortSignal): Promise<"secret" | "done"> {
    if (await this.#world.run("guarded", [], signal)) return "secret"
    const { code, text } = KEYS[key]
    const common = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
    await this.#page.guard.act(async () => {
      await this.#send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...common, ...(text && { text }) }, signal)
      await this.#send("Input.dispatchKeyEvent", { type: "keyUp", ...common }, signal)
    })
    return "done"
  }

  scroll(deltaY: number, signal: AbortSignal): Promise<void> {
    return this.#page.guard.act(() => this.#world.run("scroll", [deltaY], signal))
  }

  locate(target: Target, signal: AbortSignal): Promise<Named | ControlProblem> {
    return this.#world.run("locate", [target], signal)
  }

  async rest(signal: AbortSignal): Promise<boolean> {
    const { guard } = this.#page
    const until = Date.now() + REST_MS
    for (let wasBusy = false; ; wasBusy = true) {
      // A page that goes away meanwhile has nothing left to draw.
      await this.#world.run("drawn", [], signal).catch(() => signal.throwIfAborted())
      const left = until - Date.now()
      if (!guard.isBusy || left <= 0) return wasBusy || guard.isBusy
      await guard.idle(AbortSignal.any([signal, AbortSignal.timeout(left)])).catch(() => signal.throwIfAborted())
    }
  }

  takeStopped(): string | undefined {
    return this.#page.guard.takeStopped()
  }

  #send(method: string, params: object, signal: AbortSignal): Promise<unknown> {
    return this.#page.connection.send(this.#world, method, params, signal)
  }
}
