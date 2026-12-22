import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { HELPER_COMMAND, HELPER_SWITCH, type Settings } from "@workbench/contracts"

import { WakeFile } from "../../apps/desktop/src/infrastructure/routines/wake-file.ts"
import { HelperFolder } from "../../apps/helper/src/infrastructure/helper-folder.ts"
import { DESKTOP, type Products } from "../e2e/workbench.ts"
import type { Computer } from "../fixtures/computer.ts"
import type { WorldLink } from "../fixtures/dev-world.ts"
import type { ProductRealm } from "../fixtures/product-realm.ts"

/** The helper looks every 30 seconds, and a busy computer takes a while to start Workbench. */
export const WAKE_MS = 60_000

/** Plans a start without a window the way Workbench does before it ends, and names the file that says so. */
export async function planWake(computer: Pick<Computer, "data">, at: Date): Promise<string> {
  const folder = new HelperFolder(computer.data)
  await new WakeFile(folder).set(at)
  return folder.wakeFile
}

const HOOK = join(import.meta.dirname, "..", "fixtures", "background-world.mjs")

/**
 * Starts this member's helper as the login entry does, but from the test: the entry's own process gets the variables of the
 * real account, and this one those of the test. So the Workbench it starts finds the member's fake agents, and `realms` in
 * place of the network. `program` is the file that runs Workbench. The member turned background routines on before.
 */
export async function startHelper(computer: Computer, { server }: Products, realms: readonly ProductRealm[], program: string, env: Readonly<Record<string, string | undefined>> = {}): Promise<void> {
  const settings = await computer.settings() as Settings
  await writeFile(join(computer.data, "settings.json"), JSON.stringify({ ...settings, enabled: true }))
  await new HelperFolder(computer.data).enrol(settings.deviceId)
  const publishers = join(computer.temp, "publishers.json")
  await writeFile(publishers, "{}")
  const sites = realms.map(({ product: { id, landing } }) => ({ partition: `persist:${id}`, landing }))
  const world: WorldLink = { server: server.address, sites, tools: ["product-tools", "product-lists"], publishers }
  spawn(program, [DESKTOP, HELPER_SWITCH, HELPER_COMMAND.run, `--user-data-dir=${computer.data}`], {
    env: { ...computer.env, ...env, NODE_OPTIONS: `--require "${HOOK.replaceAll("\\", "/")}"`, WORKBENCH_DEV_WORLD: JSON.stringify(world) }, detached: true, stdio: "ignore",
  }).unref()
}
