import { rm } from "node:fs/promises"

import { HELPER_COMMAND, HELPER_PROTOCOL, type Enrolment, type HelperIdentity } from "@workbench/contracts"

import { Presence } from "./application/presence.ts"
import { FileHeartbeat } from "./infrastructure/heartbeat.ts"
import { HelperFolder } from "./infrastructure/helper-folder.ts"
import { takeLock } from "./infrastructure/lock.ts"
import { Control } from "./presentation/control.ts"

interface HelperStart {
  readonly command: string | undefined
  readonly version: string
  /** The folder that holds Workbench's own settings. */
  readonly data: () => string
  readonly write: (line: string) => Promise<void>
}

/** Runs one command to its end. The helper opens no window and starts no job. */
export async function runHelper({ command, version, data, write }: HelperStart): Promise<void> {
  switch (command) {
    case HELPER_COMMAND.identity: {
      const identity: HelperIdentity = { protocol: HELPER_PROTOCOL, version }
      return write(`${JSON.stringify(identity)}\n`)
    }
    case HELPER_COMMAND.run:
      return stayAvailable(new HelperFolder(data()), version)
    default:
      throw new Error(`Unknown helper command: ${command ?? "none"}`)
  }
}

/** Ends at once without the member's consent or when another helper is already there. */
async function stayAvailable(folder: HelperFolder, version: string): Promise<void> {
  if (!await folder.enrolment()) return
  const lock = takeLock(folder.lockFile)
  if (!lock) return
  try {
    // The consent may have been withdrawn before the lock was taken. From here on only this helper can end it.
    const enrolment = await folder.enrolment()
    if (enrolment) await serve(folder, enrolment, version)
  } finally {
    lock.release()
  }
}

async function serve(folder: HelperFolder, enrolment: Enrolment, version: string): Promise<void> {
  const stopped = new AbortController()
  const stop = () => stopped.abort()
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
  const presence = new Presence({
    deviceId: enrolment.deviceId, version, now: () => new Date(), heartbeat: new FileHeartbeat(folder.checkInFile),
  })
  const control = new Control({ secret: enrolment.secret, presence, stop })
  const address = folder.address(enrolment)
  // Holding the lock proves that a socket file found here was left by a crash. Windows keeps no such file.
  if (process.platform !== "win32") await rm(address, { force: true })
  try {
    await control.listen(address)
    await presence.stay(stopped.signal)
  } finally {
    control.close()
  }
}
