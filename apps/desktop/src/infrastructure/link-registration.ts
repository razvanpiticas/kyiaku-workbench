import { currentChannel } from "@workbench/packaging/channel"
import { app } from "electron"

import { installedProgram } from "./updater.ts"

/**
 * Tells Windows that the links of this channel open Workbench. The installed program is named, which passes a link on to
 * the version that runs. The Linux packages say it themselves in their `.desktop` file, and removing Workbench takes both
 * away. A copy run from its source leaves the member's own Workbench its links.
 */
export function registerLinks(): void {
  if (!app.isPackaged || process.platform !== "win32") return
  if (app.isDefaultProtocolClient(currentChannel.scheme, installedProgram)) return
  if (!app.setAsDefaultProtocolClient(currentChannel.scheme, installedProgram)) console.error("Windows didn't take the address that opens Workbench")
}
