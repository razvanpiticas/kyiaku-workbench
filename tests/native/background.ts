import { WakeFile } from "../../apps/desktop/src/infrastructure/routines/wake-file.ts"
import { HelperFolder } from "../../apps/helper/src/infrastructure/helper-folder.ts"
import type { Computer } from "../fixtures/computer.ts"

/** The helper looks every 30 seconds, and a busy computer takes a while to start Workbench. */
export const WAKE_MS = 60_000

/** Plans a start without a window the way Workbench does before it ends, and names the file that says so. */
export async function planWake(computer: Pick<Computer, "data">, at: Date): Promise<string> {
  const folder = new HelperFolder(computer.data)
  await new WakeFile(folder).set(at)
  return folder.wakeFile
}
