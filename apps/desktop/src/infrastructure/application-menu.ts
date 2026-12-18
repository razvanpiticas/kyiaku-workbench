import { rm } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname } from "node:path"

import { run } from "@workbench/agents"
import { currentChannel } from "@workbench/packaging/channel"
import { removeFromMac } from "@workbench/packaging/remove"
import { app, dialog, Menu, shell } from "electron"

/** Windows and Linux have no menu bar and remove Workbench through the system. macOS needs both here. */
export function installApplicationMenu(): void {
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
        { label: `Uninstall ${currentChannel.productName}…`, click: () => void uninstall() },
        { type: "separator" },
        { role: "hide" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    { role: "windowMenu" },
  ]))
}

async function uninstall(): Promise<void> {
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
      bundle: dirname(dirname(dirname(app.getPath("exe")))),
      unload: async label => {
        const { code } = await run({
          file: "/bin/launchctl",
          args: ["bootout", `gui/${process.getuid?.() ?? 0}/${label}`],
          env: process.env,
          cwd: homedir(),
        }, AbortSignal.timeout(15_000))
        return code
      },
      removeFile: file => rm(file, { force: true }),
      trash: file => shell.trashItem(file),
    })
    app.quit()
  } catch (error) {
    dialog.showErrorBox(`${name} couldn't be removed`, error instanceof Error ? error.message : String(error))
  }
}
