import { mkdir, rm } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"

import { createAgentTools, type AgentHost, type AgentTools } from "@workbench/agents"
import { WINDOWS_LINK } from "@workbench/contracts"
import { HelperFolder } from "@workbench/helper/folder"
import { PRODUCTS } from "@workbench/products"
import { app, shell } from "electron"

import { Preferences } from "../application/preferences.ts"
import type { RoutineBook } from "../application/routine-book.ts"
import { RoutineRunner } from "../application/routine-runner.ts"
import type { ThisComputer } from "../application/routine-rows.ts"
import { Terminals } from "../application/terminals.ts"
import { ownSession } from "../infrastructure/own-session.ts"
import { inShell, startProgram } from "../infrastructure/pty.ts"
import { RoutineBookFile } from "../infrastructure/routines/routine-book.ts"
import { UnattendedAgents } from "../infrastructure/routines/unattended-agents.ts"
import { WakeFile } from "../infrastructure/routines/wake-file.ts"
import { safeCause } from "../infrastructure/safe-cause.ts"
import { SessionLinks } from "../infrastructure/session/session-links.ts"
import { FileSettingsStore, SETTINGS_FILE } from "../infrastructure/settings-store.ts"
import { shellEnvironment } from "../infrastructure/shell-environment.ts"
import { isOnTrial } from "../infrastructure/trial.ts"
import { HostEvents } from "../presentation/host-events.ts"
import { createProductSites, type ProductSite } from "./product-lines.ts"
import { serveRun } from "./run-server.ts"

/** Publisher metadata and downloads stay apart from every product's browser storage. */
const PUBLISHER_PARTITION = "publishers"

/** How a program starts. */
interface Program {
  readonly file: string
  readonly args: readonly string[]
}

/** What works without a window: the sign-ins on the products' sites, the lines to their tools, the agents and the routines. */
export interface Core extends AgentTools {
  /** The folder of everything Workbench keeps for this member. */
  readonly data: string
  /** Holds one private folder for each agent at work. */
  readonly sessionFolder: string
  /** How this program starts again. */
  readonly program: Program
  /** The small programs beside it, which shells and agents start. */
  readonly launcher: string
  /** Links an agent to its private tools. */
  readonly link: Program
  readonly computer: ThisComputer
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
  /** What each product listed last about its routines. */
  readonly book: RoutineBook
  readonly routines: RoutineRunner
  /** The member's agents as a routine uses them. */
  readonly unattended: UnattendedAgents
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
      publish: settings => {
        events.publish({ type: "settings", settings })
        // The products hear at once whether background routines are on here.
        if (settings.enabled !== isOn) check()
        isOn = settings.enabled
      },
      failed: error => console.error(`saving settings failed: ${safeCause(error)}`),
    },
  )
  let isOn = preferences.current.enabled
  const sites = createProductSites(join(data, "tools"), proven.promise)
  const agentTools = createAgentTools(host)
  const program = { file: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] }
  // A package keeps these outside its archive, because shells start them.
  const launcher = join(import.meta.dirname, "..", "launcher").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked")
  // Windows has a small program of its own for the link. Elsewhere this program is the link, without a window.
  const link = process.platform === "win32" ? { file: join(launcher, WINDOWS_LINK), args: [] } : program
  const computer = { id: preferences.current.deviceId, name: hostname() }
  const book = await RoutineBookFile.open(data, () => new Date())
  const unattended = new UnattendedAgents({
    agents: agentTools.agents,
    folder: sessionFolder,
    open: async (job, signal) => {
      // Its agent may also read what the member's other products hold.
      for (const { product, access } of sites) if (preferences.current.products.includes(product.id)) access.open()
      const desks = await serveRun(job, sites, app.getVersion(), signal)
      return new SessionLinks({
        folder: sessionFolder, program: link, desks: () => desks,
        failed: error => console.error(`the link of a routine failed: ${safeCause(error)}`),
      }).open("routine")
    },
  })
  const routines = new RoutineRunner({
    computer, book,
    version: app.getVersion(),
    sources: sites.flatMap(({ runners }) => runners),
    agents: unattended,
    wake: new WakeFile(new HelperFolder(data)),
    isPaused: () => !preferences.current.enabled,
    now: () => new Date(),
    failed: (step, error) => console.error(`${step} the routines of this computer failed: ${safeCause(error)}`),
  })
  const report = (error: unknown) => console.error(`checking the routines failed: ${safeCause(error)}`)
  const check = () => void routines.check().catch(report)
  for (const { product, access } of sites) access.watch(account => { if (account) void routines.signedIn(product.id).catch(report) })
  return {
    ...agentTools,
    data, sessionFolder, onTrial, proven, events, host, terminals, preferences, sites, program, launcher, link, computer, book, routines, unattended,
    dispose: async () => {
      await Promise.all(sites.map(({ access }) => access.keep()))
    },
  }
}
