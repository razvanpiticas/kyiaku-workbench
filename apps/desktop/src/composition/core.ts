import { mkdir, rm } from "node:fs/promises"
import { join } from "node:path"

import { createAgentTools, type AgentHost, type AgentTools } from "@workbench/agents"
import { HelperFolder } from "@workbench/helper/folder"
import { PRODUCTS } from "@workbench/products"
import { app, shell } from "electron"

import { Preferences } from "../application/preferences.ts"
import { NoRoutines, type RoutineWork } from "../application/routine-work.ts"
import { Terminals } from "../application/terminals.ts"
import { ownSession } from "../infrastructure/own-session.ts"
import { inShell, startProgram } from "../infrastructure/pty.ts"
import { WakeFile } from "../infrastructure/routines/wake-file.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import { FileSettingsStore, SETTINGS_FILE } from "../infrastructure/settings-store.ts"
import { shellEnvironment } from "../infrastructure/shell-environment.ts"
import { isOnTrial } from "../infrastructure/trial.ts"
import { HostEvents } from "../presentation/host-events.ts"
import { createProductSites, type ProductSite } from "./product-lines.ts"

/** Publisher metadata and downloads stay apart from every product's browser storage. */
const PUBLISHER_PARTITION = "publishers"

/** What works without a window: the sign-ins on the products' sites, the lines to their tools, the agents and the routines. */
export interface Core extends AgentTools {
  /** The folder of everything Workbench keeps for this member. */
  readonly data: string
  /** Holds one private folder for each agent at work. */
  readonly sessionFolder: string
  /** How this program starts again. */
  readonly program: { readonly file: string, readonly args: readonly string[] }
  readonly onTrial: boolean
  /**
   * Resolves once this version proved that it works. One on trial can be stopped at any moment, so it reaches no product
   * and reports nothing before.
   */
  readonly proven: PromiseWithResolvers<true>
  readonly events: HostEvents
  readonly host: AgentHost
  readonly terminals: Terminals
  readonly preferences: Preferences
  readonly sites: readonly ProductSite[]
  readonly routines: RoutineWork
  /** Keeps what the sites changed meanwhile. The window's own parts have ended by then. */
  dispose(): Promise<void>
}

export async function createCore(): Promise<Core> {
  const onTrial = await isOnTrial()
  const proven = Promise.withResolvers<true>()
  if (!onTrial) proven.resolve(true)
  const data = app.getPath("userData")
  const neutralFolder = join(data, "checks")
  await mkdir(neutralFolder, { recursive: true })
  const sessionFolder = join(data, "sessions")
  // What a crash left. No agent works at this moment.
  await rm(sessionFolder, { recursive: true, force: true })

  const events = new HostEvents()
  const terminals = new Terminals(startProgram, (terminal, data) => events.publish({ type: "output", terminal, data }))
  const publishers = ownSession(PUBLISHER_PARTITION)
  const host: AgentHost = {
    environment: signal => shellEnvironment(neutralFolder, signal),
    fetch: (url, { signal }) => publishers.fetch(url, { signal, credentials: "omit", cache: "no-store" }),
    terminal: (id, command, signal) => terminals.run(id, inShell(command), signal),
    openExternal: url => shell.openExternal(url),
    neutralFolder,
    downloadFolder: join(data, "downloads"),
    version: app.getVersion(),
    productServers: PRODUCTS.map(({ id, toolServer }) => ({ id, origin: new URL(toolServer).origin })),
  }
  const preferences = await Preferences.load(
    new FileSettingsStore(join(data, SETTINGS_FILE)),
    {
      publish: settings => events.publish({ type: "settings", settings }),
      failed: error => console.error(`saving settings failed: ${safeCause(error)}`),
    },
  )
  const sites = createProductSites(join(data, "tools"), proven.promise)
  return {
    ...createAgentTools(host),
    data, sessionFolder, onTrial, proven, events, host, terminals, preferences, sites,
    program: { file: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] },
    routines: new NoRoutines(new WakeFile(new HelperFolder(data))),
    dispose: async () => {
      await Promise.all(sites.map(({ access }) => access.keep()))
    },
  }
}
