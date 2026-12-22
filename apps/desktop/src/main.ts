import { BACKGROUND_SWITCH, HELPER_COMMAND, HELPER_SWITCH, JOIN_SWITCH, SESSION_SWITCH } from "@workbench/contracts"
import { currentChannel } from "@workbench/packaging/channel"
import { app, dialog } from "electron"

import { remoteControl } from "./domain/remote-control.ts"
import { registerLocalScheme } from "./infrastructure/local-page.ts"
import { installedProgram, passOn } from "./infrastructure/updater.ts"

const helperAt = process.argv.indexOf(HELPER_SWITCH)
const helperCommand = helperAt === -1 ? undefined : process.argv[helperAt + 1]
const sessionAt = process.argv.indexOf(SESSION_SWITCH)
const joinAt = process.argv.indexOf(JOIN_SWITCH)
const mode = process.argv.includes(BACKGROUND_SWITCH) ? "background" : "desktop"

// Chromium's own reading of the command line, which takes more spellings than process.argv shows.
const refused = remoteControl(currentChannel.released, name => app.commandLine.hasSwitch(name))

if (refused !== undefined) {
  // Chromium opens the connection only after this module, and no other start gets these arguments passed on.
  const reason = `Workbench doesn’t start with --${refused}, because it would let another program act in your place. Start it without that option.`
  if (helperAt === -1 && sessionAt === -1 && joinAt === -1 && mode === "desktop") dialog.showErrorBox("Workbench can’t start this way", reason)
  else console.error(reason)
  app.exit(1)
} else if (sessionAt !== -1) {
  const { relaySession } = await import("./infrastructure/session/session-relay.ts")
  // Like the helper, it waits here and never opens a window or starts Chromium.
  app.exit(await relaySession(process.argv[sessionAt + 1], process.argv[sessionAt + 2]).then(() => 0, (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }))
} else if (joinAt !== -1) {
  const { joinTab } = await import("./infrastructure/session/join-tab.ts")
  app.exit(await joinTab(process.argv.slice(joinAt + 1)).then(commands => new Promise<number>(resolve => {
    process.stdout.write(commands, () => resolve(0))
  }), () => 1))
} else if (helperAt === -1 && await passOn(mode) || helperCommand === HELPER_COMMAND.run && await passOn("helper")) {
  app.exit(0)
} else if (helperAt === -1) {
  registerLocalScheme()
  const { startDesktop } = await import("./bootstrap.ts")
  // Electron becomes ready only after this module finished loading, so nothing here may wait for it.
  void startDesktop(mode)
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
    background: data => ({
      file: installedProgram,
      args: [...app.isPackaged ? [] : [app.getAppPath()], BACKGROUND_SWITCH, `--user-data-dir=${data}`],
    }),
    write: line => new Promise((resolve, reject) => {
      process.stdout.write(line, error => error ? reject(error) : resolve())
    }),
  }).then(() => 0, (error: unknown) => {
    console.error(error)
    return 1
  })
  app.exit(code)
}
