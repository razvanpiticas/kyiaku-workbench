import type { WebContents } from "electron"

import { isRunning } from "../processes.ts"

/**
 * Ends the process of a page that has one to itself, also while its code never ends. The system does it: Electron's own way
 * makes the page crash, and on Linux that leaves the member a crash report, which holds the page until all its memory is written.
 */
export function endPage(contents: WebContents): void {
  if (contents.isDestroyed()) return
  // A page that never loaded anything has none yet.
  const program = contents.getOSProcessId()
  if (program > 0 && isRunning(program)) process.kill(program, "SIGKILL")
}
