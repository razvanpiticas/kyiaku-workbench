import { homedir } from "node:os"

import type { Channel } from "./channel.ts"
import type { Layout } from "./layout.ts"
import { linuxLayout } from "./linux/install.ts"
import { macLayout } from "./macos/install.ts"
import { windowsLayout } from "./windows/install.ts"

/** Picks the layout of the computer this runs on. */
export function currentLayout(channel: Channel): Layout {
  switch (process.platform) {
    case "win32": {
      const root = process.env["SystemRoot"]
      if (!root) throw new Error("Windows didn't say where it is installed")
      return windowsLayout(channel, root)
    }
    case "darwin": return macLayout(channel, homedir())
    case "linux": return linuxLayout(channel, homedir())
    default: throw new Error(`Workbench has no updates on ${process.platform}`)
  }
}
