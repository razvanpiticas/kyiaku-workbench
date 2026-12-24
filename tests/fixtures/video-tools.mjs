// Runs in Workbench before its own code, under `pnpm dev` and in the tests that need the video tools. A program from the
// source has no signed list of them, so this gives it one, and answers the download from this computer. The released program
// has none of this.
import files from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { basename, dirname } from "node:path"

import { app, session } from "electron"

const offer = JSON.parse(process.env["WORKBENCH_OFFERED_VIDEO_TOOLS"] ?? "null")

if (offer !== null) {
  const { readFile } = files
  files.readFile = (path, ...options) => {
    const isOwn = typeof path === "string" && basename(dirname(path)) === "main" && Object.hasOwn(offer.files, basename(path))
    return isOwn ? Promise.resolve(JSON.stringify(offer.files[basename(path)])) : readFile(path, ...options)
  }
  syncBuiltinESMExports()
  void app.whenReady().then(() => {
    session.fromPartition("video-tools").protocol.handle("https", ({ signal }) => fetch(offer.server, { signal }))
  })
}
