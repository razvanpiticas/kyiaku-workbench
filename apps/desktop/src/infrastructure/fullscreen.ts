import type { BrowserWindow } from "electron"

export function followFullscreen(window: BrowserWindow, publish: (fullscreen: boolean) => void): void {
  window.on("enter-full-screen", () => publish(true))
  window.on("leave-full-screen", () => publish(false))
}
