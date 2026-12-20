import { posix } from "node:path"

import type { Channel } from "../channel.ts"
import type { Layout } from "../layout.ts"

/** Never run on a Mac yet. Each version is a whole signed bundle, because changing a bundle breaks its signature. */
export function macLayout({ productName, appId }: Channel, home: string): Layout {
  return {
    archive: "zip",
    versions: () => posix.join(macUpdates(appId, home), "versions"),
    program: folder => posix.join(folder, `${productName}.app`, "Contents", "MacOS", productName),
    unpack: archive => ({ file: "/usr/bin/ditto", args: ["-x", "-k", archive, "."] }),
  }
}

/** Apart from the app data folder, which stays when Workbench is removed. */
export function macUpdates(appId: string, home: string): string {
  return posix.join(home, "Library", "Application Support", appId)
}
