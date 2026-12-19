import { unlessAborted } from "@workbench/agents"
import { isOpenToAgents, type ProductDescriptor } from "@workbench/products"
import type { WebContents } from "electron"

import type { ControlProblem, PageDriver, PageDrivers, PageImage, PageText, PageView, PictureProblem, Stopped } from "../../application/page-tools.ts"
import { installPageScript, type PageScript, type ScreenLimits } from "./page-script.ts"
import type { RealmViews, SitePage } from "./realm-view.ts"
import type { AskMember } from "./request-guard.ts"
import { SiteWorld } from "./site-world.ts"

/** Anything else is a raw answer of the site's server, which may hold the member's access. */
const PAGE_TYPE = "text/html"
/** Still shows small text in a picture that would be too large without loss. */
const JPEG_QUALITY = 85

type AskAbout = (product: ProductDescriptor, ...request: Parameters<AskMember>) => ReturnType<AskMember>

/** Uses the pages of the product tabs through Chromium's own debugger. It opens no port, and agents see none of its commands. */
export class SiteDebuggers implements PageDrivers {
  readonly #views: RealmViews
  readonly #askMember: AskAbout
  readonly #open = new Map<WebContents, SiteDebugger>()

  constructor(views: RealmViews, askMember: AskAbout) {
    this.#views = views
    this.#askMember = askMember
  }

  open(product: string): PageDriver {
    const page = this.#views.page(product)
    if (!page) throw new Error(`${product} has no open view`)
    const { contents } = page
    const existing = this.#open.get(contents)
    if (existing) return existing
    const driver = new SiteDebugger(page)
    page.guard.askMember = request => this.#askMember(page.product, request)
    this.#open.set(contents, driver)
    contents.once("destroyed", () => this.#open.delete(contents))
    return driver
  }

  release(): void {
    for (const driver of this.#open.values()) driver.release()
    this.#open.clear()
  }
}

class SiteDebugger implements PageDriver {
  readonly #page: SitePage
  readonly #contents: WebContents
  readonly #world: SiteWorld<PageScript>

  constructor(page: SitePage) {
    this.#page = page
    this.#contents = page.contents
    this.#world = new SiteWorld({ connection: page.connection, name: "workbenchPage", install: installPageScript })
    // A window behind another one stops drawing, and a page that isn't drawn ignores the mouse.
    this.#contents.setBackgroundThrottling(false)
  }

  release(): void {
    this.#page.guard.askMember = undefined
    this.#contents.setBackgroundThrottling(true)
    this.#world.release()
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

  async click(reading: number, index: number, signal: AbortSignal): Promise<ControlProblem | "done"> {
    const spot = await this.#world.run("aim", [reading, index], signal)
    if (typeof spot === "string") return spot
    await this.#page.guard.act(async () => {
      await this.#send("Input.dispatchMouseEvent", { type: "mouseMoved", ...spot }, signal)
      for (const type of ["mousePressed", "mouseReleased"]) {
        await this.#send("Input.dispatchMouseEvent", { type, ...spot, button: "left", clickCount: 1 }, signal)
      }
    })
    return "done"
  }

  type(reading: number, index: number, text: string, signal: AbortSignal): Promise<ControlProblem | "done"> {
    return this.#page.guard.act(() => this.#world.run("type", [reading, index, text], signal))
  }

  async scroll(deltaY: number, signal: AbortSignal): Promise<void> {
    const { width, height } = await this.view(signal)
    const wheel = { type: "mouseWheel", x: width / 2, y: height / 2, deltaX: 0, deltaY }
    await this.#page.guard.act(() => this.#send("Input.dispatchMouseEvent", wheel, signal))
  }

  takeStopped(): Stopped | undefined {
    return this.#page.guard.takeStopped()
  }

  #send(method: string, params: object, signal: AbortSignal): Promise<unknown> {
    return this.#page.connection.send(this.#world, method, params, signal)
  }
}
