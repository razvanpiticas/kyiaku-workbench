import { app, type BrowserWindow } from "electron"

import { comeBack } from "./updater.ts"

/** Keeps one copy open, and ends running installers, sign-ins, agents and helper starts before the program leaves. */
export function manageLifetime(window: BrowserWindow, dispose: () => Promise<unknown>): void {
  let leaving = false
  let stopped = false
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
