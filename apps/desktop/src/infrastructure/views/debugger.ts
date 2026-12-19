import { isOpenToAgents } from "@workbench/products"
import type { WebContents } from "electron"
import { z } from "zod"

import type { ControlProblem, PageDriver, PageDrivers, PageImage, PageText, PageView, PictureProblem } from "../../application/page-tools.ts"
import { unlessAborted } from "../unless-aborted.ts"
import { installPageScript, type PageScript, type ScreenLimits } from "./page-script.ts"
import type { RealmViews, SitePage } from "./realm-view.ts"

const PROTOCOL = "1.3"
const WORLD = "workbench"
/** Anything else is a raw answer of the site's server, which may hold the member's access. */
const PAGE_TYPE = "text/html"
/** Still shows small text in a picture that would be too large without loss. */
const JPEG_QUALITY = 85

const frameTreeSchema = z.object({
  frameTree: z.object({ frame: z.object({ id: z.string(), loaderId: z.string(), url: z.string(), urlFragment: z.string().default(""), mimeType: z.string() }) }),
})
const worldSchema = z.object({ executionContextId: z.int() })
const evaluatedSchema = z.object({ result: z.object({ value: z.unknown().optional() }), exceptionDetails: z.unknown().optional() })

/** Uses the pages of the product tabs through Chromium's own debugger. It opens no port, and agents see none of its commands. */
export class SiteDebuggers implements PageDrivers {
  readonly #views: RealmViews
  readonly #open = new Map<WebContents, SiteDebugger>()

  constructor(views: RealmViews) {
    this.#views = views
  }

  open(product: string): PageDriver {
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

  release(): void {
    for (const driver of this.#open.values()) driver.release()
    this.#open.clear()
  }
}

class SiteDebugger implements PageDriver {
  readonly #page: SitePage
  readonly #contents: WebContents
  /** The world that holds the page script, and the document it belongs to. */
  #world: { readonly loader: string, readonly context: number } | undefined

  constructor(page: SitePage) {
    this.#page = page
    this.#contents = page.contents
    // A window behind another one stops drawing, and a page that isn't drawn ignores the mouse.
    this.#contents.setBackgroundThrottling(false)
  }

  release(): void {
    this.#contents.setBackgroundThrottling(true)
    if (this.#contents.debugger.isAttached()) this.#contents.debugger.detach()
  }

  async document(signal: AbortSignal): Promise<string | undefined> {
    const { loader, url, mimeType } = await this.#frame(signal)
    const address = new URL(url)
    if (mimeType !== PAGE_TYPE || !isOpenToAgents(this.#page.product, address)) return undefined
    // A site may keep its document and its controls for another record, and then only the address changes.
    return `${loader} ${address.href}`
  }

  view(signal: AbortSignal): Promise<PageView> {
    return this.#run("position", [], signal)
  }

  read(reading: number, limits: ScreenLimits, signal: AbortSignal): Promise<PageText> {
    return this.#run("read", [reading, limits], signal)
  }

  async capture(maxBytes: number, signal: AbortSignal): Promise<PageImage | PictureProblem> {
    const before = await this.#run("unfit", [], signal)
    if (before) return before
    const { width } = await this.view(signal)
    const image = (await unlessAborted(this.#contents.capturePage(), signal)).resize({ width })
    // A field may have appeared while the picture was taken.
    const after = await this.#run("unfit", [], signal)
    if (after) return after
    const png = image.toPNG()
    if (png.length <= maxBytes) return { mimeType: "image/png", data: png.toString("base64") }
    const jpeg = image.toJPEG(JPEG_QUALITY)
    return jpeg.length <= maxBytes ? { mimeType: "image/jpeg", data: jpeg.toString("base64") } : "tooLarge"
  }

  async click(reading: number, index: number, signal: AbortSignal): Promise<ControlProblem | "done"> {
    const spot = await this.#run("aim", [reading, index], signal)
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
    return this.#page.guard.act(() => this.#run("type", [reading, index, text], signal))
  }

  async scroll(deltaY: number, signal: AbortSignal): Promise<void> {
    const { width, height } = await this.view(signal)
    const wheel = { type: "mouseWheel", x: width / 2, y: height / 2, deltaX: 0, deltaY }
    await this.#page.guard.act(() => this.#send("Input.dispatchMouseEvent", wheel, signal))
  }

  takeStopped(): string | undefined {
    return this.#page.guard.takeStopped()
  }

  async #frame(signal: AbortSignal): Promise<{ id: string, loader: string, url: string, mimeType: string }> {
    const { frameTree: { frame } } = frameTreeSchema.parse(await this.#send("Page.getFrameTree", {}, signal))
    return { id: frame.id, loader: frame.loaderId, url: `${frame.url}${frame.urlFragment}`, mimeType: frame.mimeType }
  }

  /** Runs one function of the page script in the document that is there now. */
  async #run<Name extends keyof PageScript>(
    name: Name, args: Parameters<PageScript[Name]>, signal: AbortSignal,
  ): Promise<ReturnType<PageScript[Name]>> {
    const context = await this.#context(signal)
    const expression = `workbenchPage.${name}(${args.map(value => JSON.stringify(value)).join()})`
    return await this.#evaluate(expression, context, signal) as ReturnType<PageScript[Name]>
  }

  async #context(signal: AbortSignal): Promise<number> {
    const { id, loader } = await this.#frame(signal)
    if (this.#world?.loader === loader) return this.#world.context
    const { executionContextId } = worldSchema.parse(
      await this.#send("Page.createIsolatedWorld", { frameId: id, worldName: WORLD }, signal))
    await this.#evaluate(`(${String(installPageScript)})()`, executionContextId, signal)
    this.#world = { loader, context: executionContextId }
    return executionContextId
  }

  async #evaluate(expression: string, contextId: number, signal: AbortSignal): Promise<unknown> {
    const answer = evaluatedSchema.parse(await this.#send("Runtime.evaluate", { expression, contextId, returnByValue: true }, signal))
    if (answer.exceptionDetails !== undefined) throw new Error("The page script failed")
    return answer.result.value
  }

  #send(method: string, params: object, signal: AbortSignal): Promise<unknown> {
    const { debugger: connection } = this.#contents
    if (!connection.isAttached()) connection.attach(PROTOCOL)
    return unlessAborted(connection.sendCommand(method, params), signal)
  }
}
