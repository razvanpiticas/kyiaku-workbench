import { app, type BrowserWindow } from "electron"

import { comeBack } from "./updater.ts"

interface Lifetime {
  /** False while the member still has to read what closing the window does. */
  readonly mayClose: () => boolean
  readonly dispose: () => Promise<unknown>
}

/**
 * Keeps one copy open, and ends running installers, sign-ins, agents and helper starts before the program leaves. Only
 * the member's own wish to close the window can wait. A system that shuts down gives no time for a question.
 */
export function manageLifetime(window: BrowserWindow, { mayClose, dispose }: Lifetime): void {
  let leaving = false
  let stopped = false
  window.on("close", event => {
    if (leaving || mayClose()) return
    event.preventDefault()
    // It can be closed from the taskbar, where nobody would see why it stays.
    if (window.isMinimized()) window.restore()
  })
  app.on("window-all-closed", () => app.quit())
  app.on("before-quit", event => {
    if (stopped) return
    event.preventDefault()
    if (leaving) return
    leaving = true
    void dispose().finally(() => {
      stopped = true
      app.quit()
    })
  })
  app.on("second-instance", () => {
    if (leaving) {
      // This copy has no window to show any more, so a new one starts as soon as it is gone.
      comeBack()
      return
    }
    if (window.isMinimized()) window.restore()
    window.focus()
  })
}
