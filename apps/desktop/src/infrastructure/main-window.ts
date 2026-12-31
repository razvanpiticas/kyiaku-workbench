import { BrowserWindow, screen } from "electron"

import { LOCAL_ORIGIN } from "./local-page.ts"
import { openingSize } from "./opening-size.ts"

/** The trusted window. It shows only Workbench's own page, and stays hidden until the caller shows it. */
export function createMainWindow(preload: string): BrowserWindow {
  const window = new BrowserWindow({
    ...openingSize(screen.getPrimaryDisplay().workAreaSize),
    minWidth: 390,
    minHeight: 480,
    show: false,
    backgroundColor: "#141415",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#00000000", symbolColor: "#e5d7c3", height: 49 },
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  window.webContents.on("will-navigate", event => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))
  window.webContents.session.setPermissionCheckHandler(() => false)
  return window
}

export async function openLocalPage(window: BrowserWindow): Promise<void> {
  let closing = false
  window.once("close", () => { closing = true })
  try {
    await window.loadURL(`${LOCAL_ORIGIN}/`)
  } catch (error) {
    // Leaving before the page is there ends the load too, and that isn't a failed start.
    if (!closing) throw error
  }
}
