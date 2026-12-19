import type { BrowserWindow, WebContents } from "electron"

/**
 * Escape leaves full screen even while a site has the keyboard. The site doesn't see that key press, so one press
 * does one thing.
 */
export function leaveFullscreenOnEscape(window: BrowserWindow, site: WebContents): void {
  site.on("before-input-event", (event, { type, key }) => {
    if (type !== "keyDown" || key !== "Escape" || !window.isFullScreen()) return
    event.preventDefault()
    window.setFullScreen(false)
  })
}

export function followFullscreen(window: BrowserWindow, publish: (fullscreen: boolean) => void): void {
  window.on("enter-full-screen", () => publish(true))
  window.on("leave-full-screen", () => publish(false))
}
