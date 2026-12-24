import type { Bounds } from "@workbench/contracts"
import type { BrowserWindow, WebContents } from "electron"

/**
 * Gives the site whose page fills the screen the whole window, and its place back afterwards. Chromium brings the window to
 * full screen by itself, but leaves the view where it was.
 */
export class SiteFullscreen {
  readonly #window: BrowserWindow
  readonly #changed: () => void
  #filling: WebContents | undefined

  /** `changed` puts the views where they belong now. */
  constructor(window: BrowserWindow, changed: () => void) {
    this.#window = window
    this.#changed = changed
    window.on("resize", () => { if (this.#filling) changed() })
  }

  follow(site: WebContents): void {
    const left = () => {
      if (this.#filling !== site) return
      this.#filling = undefined
      this.#changed()
    }
    site.on("enter-html-full-screen", () => {
      this.#filling = site
      this.#changed()
    })
    site.on("leave-html-full-screen", left)
    site.once("destroyed", left)
    // Escape leaves full screen even while a site has the keyboard. The site doesn't see that key press, so one press does
    // one thing. A page that fills the screen itself leaves by Chromium's own Escape.
    site.on("before-input-event", (event, { type, key }) => {
      if (type !== "keyDown" || key !== "Escape" || !this.#window.isFullScreen() || this.#filling === site) return
      event.preventDefault()
      this.#window.setFullScreen(false)
    })
  }

  /** The whole window for the site that fills it. */
  boundsOf(site: WebContents): Bounds | undefined {
    if (this.#filling !== site) return undefined
    const { width, height } = this.#window.getContentBounds()
    return { x: 0, y: 0, width, height }
  }

  /** Another site is shown, so none may stay behind the full screen. */
  show(site: WebContents | undefined): void {
    if (this.#filling && this.#filling !== site) this.#window.setFullScreen(false)
  }
}
