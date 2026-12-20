import { homedir } from "node:os"
import { dirname } from "node:path"

import { currentChannel } from "@workbench/packaging/channel"
import { removeFromMac } from "@workbench/packaging/remove"
import { app, dialog, Menu, shell, type BrowserWindow } from "electron"
import { promises as originalFs } from "original-fs"

import { unloadMacAgent } from "./login-registration.ts"
import { installedProgram } from "./updater.ts"

/** Windows and Linux have no menu bar and remove Workbench through the system. macOS needs both here. */
export function installApplicationMenu(window: BrowserWindow, stopHelper: () => Promise<void>): void {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null)
    return
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: currentChannel.productName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: `Uninstall ${currentChannel.productName}…`, click: () => void uninstall(stopHelper) },
        { type: "separator" },
        { role: "hide" },
        // The role would end the program without asking the window, which may still have something to say.
        { label: `Quit ${currentChannel.productName}`, accelerator: "Command+Q", click: () => window.close() },
      ],
    },
    { role: "editMenu" },
    { role: "windowMenu" },
  ]))
}

async function uninstall(stopHelper: () => Promise<void>): Promise<void> {
  const name = currentChannel.productName
  const { response } = await dialog.showMessageBox({
    type: "warning",
    message: `Uninstall ${name} and its background helper?`,
    detail: "Agents, their sign-ins, plugins and schedules stay on this computer.",
    buttons: ["Uninstall", "Cancel"],
    defaultId: 1,
    cancelId: 1,
  })
  if (response !== 0) return
  try {
    await removeFromMac(currentChannel, {
      home: homedir(),
      // .../Workbench.app/Contents/MacOS/Workbench
      bundle: dirname(dirname(dirname(installedProgram))),
      unload: unloadMacAgent,
      removeFile: file => originalFs.rm(file, { force: true }),
      stopHelper,
      removeFolder: folder => originalFs.rm(folder, { recursive: true, force: true }),
      trash: file => shell.trashItem(file),
    })
    app.quit()
  } catch (error) {
    dialog.showErrorBox(`${name} couldn't be removed`, error instanceof Error ? error.message : String(error))
  }
}
