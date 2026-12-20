import { HELPER_COMMAND, HELPER_SWITCH, SESSION_SWITCH } from "@workbench/contracts"
import { app } from "electron"

import { registerLocalScheme } from "./infrastructure/local-page.ts"
import { passOn } from "./infrastructure/updater.ts"

const helperAt = process.argv.indexOf(HELPER_SWITCH)
const helperCommand = helperAt === -1 ? undefined : process.argv[helperAt + 1]
const sessionAt = process.argv.indexOf(SESSION_SWITCH)

if (sessionAt !== -1) {
  const { relaySession } = await import("./infrastructure/session/session-relay.ts")
  // Like the helper, it waits here and never opens a window or starts Chromium.
  app.exit(await relaySession(process.argv[sessionAt + 1]).then(() => 0, (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }))
} else if (helperAt === -1 && await passOn("desktop") || helperCommand === HELPER_COMMAND.run && await passOn("helper")) {
  app.exit(0)
} else if (helperAt === -1) {
  registerLocalScheme()
  const { startDesktop } = await import("./bootstrap.ts")
  // Electron becomes ready only after this module finished loading, so nothing here may wait for it.
  void startDesktop()
} else if (helperCommand === HELPER_COMMAND.launch) {
  // Electron closes everything it inherited before it starts the next process. Node has no way to.
  app.relaunch({ args: process.argv.slice(1).with(helperAt, HELPER_COMMAND.run) })
  app.exit(0)
} else {
  const { runHelper } = await import("@workbench/helper")
  // Waiting here keeps Electron from getting ready, so the helper never opens a window or starts Chromium.
  const code = await runHelper({
    command: helperCommand,
    version: app.getVersion(),
    data: () => app.getPath("userData"),
    write: line => new Promise((resolve, reject) => {
      process.stdout.write(line, error => error ? reject(error) : resolve())
    }),
  }).then(() => 0, (error: unknown) => {
    console.error(error)
    return 1
  })
  app.exit(code)
}
