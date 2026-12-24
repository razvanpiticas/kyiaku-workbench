import { join } from "node:path"

import { currentChannel } from "@workbench/packaging/channel"
import { app, dialog } from "electron"

import { createCore } from "./composition/core.ts"
import { openWindow } from "./composition/window.ts"
import { linkFrom } from "./domain/open-link.ts"
import { Lifetime } from "./infrastructure/lifetime.ts"
import { registerLinks } from "./infrastructure/link-registration.ts"
import { serveLocalPage } from "./infrastructure/local-page.ts"
import { ownSession } from "./infrastructure/own-session.ts"
import { safeCause } from "./infrastructure/safe-cause.ts"
import { isOnTrial } from "./infrastructure/trial.ts"
import { takePlace, type StartMode } from "./infrastructure/updater.ts"

/**
 * Starts Workbench with its window, or without one for the member's routines. A copy that runs already hears what this
 * start was for, and this one ends.
 */
export async function startDesktop(mode: StartMode): Promise<void> {
  app.setName(currentChannel.productName)
  // The same name as the installer's shortcut, so a pinned Workbench doesn't point into one version's folder.
  if (app.isPackaged && process.platform === "win32") app.setAppUserModelId(currentChannel.appId)
  if (!await takePlace(mode)) {
    app.quit()
    return
  }
  const core = app.whenReady().then(async () => {
    // The window's session exists already, and it would ask for a dictionary before the window is there.
    ownSession()
    await servePage()
    return createCore()
  })
  registerLinks()
  const linkOf = (args: readonly string[]) => linkFrom(args, currentChannel.scheme)
  const lifetime = new Lifetime({ core, openWindow, linkFrom: linkOf, failed: leave })
  try {
    const opened = mode === "desktop" ? lifetime.open(linkOf(process.argv)) : undefined
    await Promise.all([opened, lifetime.check()])
  } catch (error) {
    await leave(error, mode)
  }
}

/** Only a program built by `pnpm dev` reads the variable. A released build has the branch and its module cut out. */
async function servePage(): Promise<void> {
  if (process.env["WORKBENCH_DEV_SERVER"] !== undefined) {
    const { serveDevPage } = await import("./infrastructure/dev-page.ts")
    serveDevPage(process.env["WORKBENCH_DEV_SERVER"])
  } else {
    serveLocalPage(join(import.meta.dirname, "..", "renderer"))
  }
}

/** Ends a Workbench that can't do what somebody started it for. */
async function leave(error: unknown, mode: StartMode = "desktop"): Promise<void> {
  // Nobody sees a start without a window. After a trial the installed version waits to take over again, and a message would hold it back.
  if (mode === "background" || await isOnTrial()) console.error(`the start failed: ${safeCause(error)}`)
  else dialog.showErrorBox(`${currentChannel.productName} couldn't start`, error instanceof Error ? error.message : String(error))
  app.exit(1)
}
