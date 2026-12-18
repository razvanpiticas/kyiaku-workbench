import { HELPER_SWITCH } from "@workbench/contracts"
import { app } from "electron"

import { registerLocalScheme } from "./infrastructure/local-page.ts"

const helperAt = process.argv.indexOf(HELPER_SWITCH)

if (helperAt === -1) {
  registerLocalScheme()
  const { startDesktop } = await import("./bootstrap.ts")
  // Electron becomes ready only after this module finished loading, so nothing here may wait for it.
  void startDesktop()
} else {
  const { runHelper } = await import("@workbench/helper")
  await runHelper({
    command: process.argv[helperAt + 1],
    version: app.getVersion(),
    write: line => new Promise((resolve, reject) => {
      process.stdout.write(line, error => error ? reject(error) : resolve())
    }),
  })
  app.exit(0)
}
