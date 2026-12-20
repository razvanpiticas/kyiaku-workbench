import { win32 } from "node:path"

import type { Channel } from "../channel.ts"
import type { Layout } from "../layout.ts"

/** Versions sit inside the installed folder, so the uninstaller takes them along. */
export function windowsLayout({ productName }: Channel, systemRoot: string): Layout {
  return {
    archive: "zip",
    versions: installed => win32.join(win32.dirname(installed), "versions"),
    program: folder => win32.join(folder, `${productName}.exe`),
    unpack: archive => ({ file: win32.join(systemRoot, "System32", "tar.exe"), args: ["-xf", archive] }),
  }
}
