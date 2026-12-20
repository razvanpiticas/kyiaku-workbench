import { setTimeout as delay } from "node:timers/promises"

import { app, type BrowserWindow } from "electron"

import { openLocalPage } from "./main-window.ts"
import { PlainError } from "./safe-cause.ts"
import { createBundleStore, installedProgram } from "./updater.ts"

/** Counts from the end of the page's load, so only a broken page needs longer. */
const DRAW_TIMEOUT_MS = 15_000

interface Trial {
  readonly window: BrowserWindow
  /** Resolves once the window's page shows the state it was sent. */
  readonly drawn: Promise<unknown>
  /** Rejects when this version's helper doesn't work. */
  readonly helperWorks: () => Promise<void>
}

/** A version that was never used before has to show that it works. */
export async function isOnTrial(): Promise<boolean> {
  return installedProgram !== process.execPath && !await createBundleStore().isProven(app.getVersion())
}

/** Marks this version as one that works, or rejects. The installed version is waiting to take over again. */
export async function passTrial({ window, drawn, helperWorks }: Trial): Promise<void> {
  await openLocalPage(window)
  await inTime(drawn)
  await helperWorks()
  await createBundleStore().prove(app.getVersion())
  // Only now, so nobody starts working in a window that may have to give way.
  if (!window.isDestroyed()) window.show()
}

/** A page can load and still show nothing. */
async function inTime(drawn: Promise<unknown>): Promise<void> {
  await Promise.race([drawn, delay(DRAW_TIMEOUT_MS, undefined, { ref: false }).then(() => {
    throw new PlainError("The page of this version showed nothing")
  })])
}
