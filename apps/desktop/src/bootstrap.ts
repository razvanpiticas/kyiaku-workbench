import { createHash } from "node:crypto"
import { mkdir, readFile, rm, stat } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { join } from "node:path"

import { createAgentTools, removeLeftDownloads, SETUP_INSTRUCTIONS, type AgentHost } from "@workbench/agents"
import { HELPER_COMMAND, HELPER_SWITCH, RELEASE_TRUST_FILE, releaseTrustSchema, WINDOWS_LINK, type HostEvent, type TabKey } from "@workbench/contracts"
import { HelperFolder } from "@workbench/helper/folder"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"
import { PRODUCTS } from "@workbench/products"
import { app, dialog, shell } from "electron"

import { Metrics } from "./application/metrics.ts"
import { Preferences } from "./application/preferences.ts"
import { Presence } from "./application/presence.ts"
import { RealmAccess } from "./application/realm-access.ts"
import { Restart } from "./application/restart.ts"
import { Questions } from "./application/questions.ts"
import { RevealChange } from "./application/reveal-change.ts"
import { Sessions } from "./application/sessions.ts"
import { Setup } from "./application/setup.ts"
import { Terminals } from "./application/terminals.ts"
import { Updates } from "./application/updates.ts"
import { createProductSites } from "./composition/product-lines.ts"
import { serveSession } from "./composition/session-server.ts"
import { ProductRoutines } from "./infrastructure/access/product-routines.ts"
import { installApplicationMenu } from "./infrastructure/application-menu.ts"
import { followFullscreen } from "./infrastructure/fullscreen.ts"
import { LocalHelperLink } from "./infrastructure/helper-link.ts"
import { HelperTool } from "./infrastructure/helper-tool.ts"
import { InputCheck } from "./infrastructure/input-check.ts"
import { LOCAL_ORIGIN, serveLocalPage } from "./infrastructure/local-page.ts"
import { manageLifetime } from "./infrastructure/lifetime.ts"
import { createLoginRegistration } from "./infrastructure/login-registration.ts"
import { createMainWindow, openLocalPage } from "./infrastructure/main-window.ts"
import { ownSession } from "./infrastructure/own-session.ts"
import { processes } from "./infrastructure/processes.ts"
import { inShell, startProgram } from "./infrastructure/pty.ts"
import { PlainError, safeCause } from "./infrastructure/safe-cause.ts"
import { SessionLinks } from "./infrastructure/session/session-links.ts"
import { LocalTabDoors } from "./infrastructure/session/tab-doors.ts"
import { FileSettingsStore, SETTINGS_FILE } from "./infrastructure/settings-store.ts"
import { shellEnvironment } from "./infrastructure/shell-environment.ts"
import { MemberShells } from "./infrastructure/shells.ts"
import { SignedReleases } from "./infrastructure/signed-releases.ts"
import { onTabKey } from "./infrastructure/tab-keys.ts"
import { HttpTracking, pseudonym, trackingAddress, TRACKING_VARIABLE } from "./infrastructure/tracking.ts"
import { isOnTrial, passTrial } from "./infrastructure/trial.ts"
import { createBundleStore, installedProgram, restartWorkbench } from "./infrastructure/updater.ts"
import { SiteDebuggers } from "./infrastructure/views/debugger.ts"
import { SiteOverlays } from "./infrastructure/views/overlay.ts"
import { ProductRecords } from "./infrastructure/views/product-records.ts"
import { RealmMemberships } from "./infrastructure/views/realm-memberships.ts"
import { RealmViews } from "./infrastructure/views/realm-view.ts"
import { registerIpc, sendEvent, sendKey } from "./presentation/ipc.ts"

/** Publisher metadata and downloads stay apart from every product's browser storage. */
const PUBLISHER_PARTITION = "publishers"
/** Usage events carry nothing of any sign-in. */
const TRACKING_PARTITION = "tracking"

export async function startDesktop(): Promise<void> {
  app.setName(currentChannel.productName)
  // The same name as the installer's shortcut, so a pinned Workbench doesn't point into one version's folder.
  if (app.isPackaged && process.platform === "win32") app.setAppUserModelId(currentChannel.appId)
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  try {
    await app.whenReady()
    // The window's session exists already, and it would ask for a dictionary before the window is there.
    ownSession()
    await compose()
  } catch (error) {
    // The installed version is waiting to take over again, and a message would hold it back.
    if (await isOnTrial()) return leaveTrial(error)
    dialog.showErrorBox(`${currentChannel.productName} couldn't start`, error instanceof Error ? error.message : String(error))
    app.exit(1)
  }
}

function leaveTrial(error: unknown): void {
  console.error(`the first start failed: ${safeCause(error)}`)
  app.exit(1)
}

async function compose(): Promise<void> {
  const onTrial = await isOnTrial()
  // A version on trial can be stopped at any moment, so it reaches no product and reports nothing before it is proven.
  const proven = Promise.withResolvers<true>()
  if (!onTrial) proven.resolve(true)
  const data = app.getPath("userData")
  const neutralFolder = join(data, "checks")
  await mkdir(neutralFolder, { recursive: true })
  const home = homedir()
  // Where a tab starts while the member has used no folder.
  const start = join(home, "Workbench")
  await mkdir(start, { recursive: true }).catch((error: unknown) => console.error("Workbench couldn't make its folder", error))

  // Only a program built by `pnpm dev` reads this. A released build has the branch and its module cut out.
  if (process.env["WORKBENCH_DEV_SERVER"] !== undefined) {
    const { serveDevPage } = await import("./infrastructure/dev-page.ts")
    serveDevPage(process.env["WORKBENCH_DEV_SERVER"])
  } else {
    serveLocalPage(join(import.meta.dirname, "..", "renderer"))
  }
  const window = createMainWindow(join(import.meta.dirname, "..", "preload", "index.cjs"))
  const publish = (event: HostEvent) => sendEvent(window, event)
  followFullscreen(window, fullscreen => publish({ type: "window", fullscreen }))

  const terminals = new Terminals(startProgram, (terminal, data) => publish({ type: "output", terminal, data }))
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
  await removeLeftDownloads(host.downloadFolder).catch((error: unknown) => {
    // An installer that outlived Workbench may still hold its file. The next start tries again.
    console.error(`removing old downloads failed: ${safeCause(error)}`)
  })
  const preferences = await Preferences.load(
    new FileSettingsStore(join(data, SETTINGS_FILE)),
    {
      publish: settings => publish({ type: "settings", settings }),
      failed: error => console.error(`saving settings failed: ${safeCause(error)}`),
    },
  )
  const metrics = new Metrics({
    tracking: createTracking(proven.promise),
    deviceId: preferences.current.deviceId,
    setup: () => preferences.current.setup,
    pseudonym,
    now: () => new Date(),
    failed: error => console.error(`reporting usage failed: ${safeCause(error)}`),
  })
  // An earlier version kept an access of its own for each agent here, and needs it if this one doesn't prove itself.
  void proven.promise.then(() => rm(join(data, "access"), { recursive: true, force: true })).catch((error: unknown) => {
    console.error(`removing an earlier access failed: ${safeCause(error)}`)
  })
  const sites = createProductSites(join(data, "tools"), proven.promise)
  const program = { file: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] }
  const helperArgs = (command: string) => [...program.args, HELPER_SWITCH, command, `--user-data-dir=${data}`]
  const presence = new Presence({
    name: hostname(),
    version: app.getVersion(),
    consent: preferences,
    registration: createLoginRegistration({
      name: startupEntry(data),
      label: `${currentChannel.productName} background routines`,
      file: installedProgram,
      args: helperArgs(HELPER_COMMAND.run),
      launchArgs: helperArgs(HELPER_COMMAND.launch),
      folder: data,
    }),
    link: new LocalHelperLink(new HelperFolder(data)),
    routines: sites.flatMap(({ product: { reads }, line }) => reads.routines ? [new ProductRoutines(line, reads.routines, {
      now: () => new Date(),
      failed: (product, error) => console.error(`reading the routines of ${product} failed: ${safeCause(error)}`),
    })] : []),
    now: () => new Date(),
    publish,
    failed: (action, error) => console.error(`background ${action} failed: ${safeCause(error)}`),
  })
  const { agents, profileTools } = createAgentTools(host)
  const setup = new Setup({
    device: preferences.current.deviceId,
    tools: [
      ...agents,
      ...profileTools,
      new HelperTool({ ...program, version: app.getVersion(), cwd: neutralFolder }, presence),
    ],
    publish: event => {
      metrics.observed(event.row)
      publish(event)
    },
    log: {
      failure: ({ operationId, tool, action, error }) =>
        console.error(`setup ${action} ${tool} ${operationId} failed: ${safeCause(error)}`),
    },
  })
  const hearKey = (key: TabKey) => sendKey(window, key)
  onTabKey(window.webContents, hearKey)
  const views = new RealmViews(window, PRODUCTS, hearKey)
  const memberships = new RealmMemberships(sites, (product, account) => metrics.member(product, account))
  const realms = new RealmAccess({
    products: PRODUCTS.map(({ id, label }) => ({ id, label })),
    views,
    memberships,
    listener: {
      publish: state => publish({ type: "sites", ...state }),
      left: product => metrics.member(product, undefined),
      keep: products => preferences.keep(products),
      failed: (product, step, error) => console.error(`${step} the ${product} session failed: ${safeCause(error)}`),
    },
  })
  for (const { product, access } of sites) {
    access.watch(account => {
      realms.identified(product.id, account?.name)
      // What the page shows was another account's.
      realms.outdated(product.id, "account")
    })
  }
  const overlays = new SiteOverlays(views, error => console.error(`drawing on a site failed: ${safeCause(error)}`))
  // Lists, records and questions stand in the console in the order they came.
  let place = 0
  const order = () => ++place
  const questions = new Questions({ order, publish })
  const reveals: RevealChange = new RevealChange({
    order,
    realms,
    records: new ProductRecords(sites),
    marks: overlays,
    measures: metrics,
    inFront: session => sessions.state.active === session,
    publish,
    failed: (product, error) => console.error(`asking ${product} about a record failed: ${safeCause(error)}`),
  })

  const debuggers = new SiteDebuggers(views)
  const sessionFolder = join(data, "sessions")
  // A package keeps these outside its archive, because shells start them.
  const launcher = join(import.meta.dirname, "..", "launcher").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked")
  const links = new SessionLinks({
    folder: sessionFolder,
    // Windows has a small program of its own for the link. Elsewhere this program is the link, without a window.
    program: process.platform === "win32" ? { file: join(launcher, WINDOWS_LINK), args: [] } : program,
    desks: session => serveSession({
      lines: sites.map(({ line }) => line), realms, reveals, questions, debuggers, overlays, session, inFront: () => sessions.state.active === session,
    }),
    failed: error => console.error(`a session link failed: ${safeCause(error)}`),
  })
  await links.clear()
  const shells = await MemberShells.find(launcher, neutralFolder)
  const sessions: Sessions = new Sessions({
    agents,
    shells,
    doors: new LocalTabDoors({ folder: sessionFolder, commands: join(launcher, "commands"), program }),
    terminals,
    processes,
    tools: links,
    preferences,
    start,
    isFolder: folder => stat(folder).then(found => found.isDirectory(), () => false),
    listener: {
      publish: state => publish({ type: "sessions", ...state, sessions: [...state.sessions] }),
      began: (session, run) => {
        metrics.began(run)
        reveals.begin(session, run)
        questions.begin(session)
      },
      stopped: run => metrics.stopped(run),
      closed: session => {
        reveals.end(session)
        questions.end(session)
      },
      observed: (profile, row) => setup.observe(profile, row),
      failed: ({ agent, step, error }) => console.error(`${agent ?? "a shell"} ${step} failed: ${safeCause(error)}`),
    },
  })

  const updates = app.isPackaged ? await createUpdates(host, publish) : undefined

  const drawn = Promise.withResolvers<true>()
  const input = new InputCheck(window, page => console.error(`page ${page} of the window got no input`))
  registerIpc({
    window,
    origin: LOCAL_ORIGIN,
    computer: hostname(),
    setup,
    preferences,
    presence,
    realms,
    reveals,
    questions,
    version: app.getVersion(),
    updates,
    restart: new Restart({ sessions, reveals, setup, presence, restart: restartWorkbench }),
    drawn: () => drawn.resolve(true),
    sessions,
    shells: shells.all,
    home,
    start,
    chooseFolder: async () => {
      const { filePaths: [folder] } = await dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"], defaultPath: preferences.current.folders[0] ?? start })
      // Saved at once: the system's window took the focus, so the list that asked has closed meanwhile.
      if (folder !== undefined) await preferences.chose(folder)
      return folder
    },
    terminals,
    worked: () => metrics.worked(),
    getsInput: () => input.passes(),
    openLink: url => shell.openExternal(url),
    openInstructions: async tool => {
      const url = SETUP_INSTRUCTIONS[tool]
      if (url === undefined) throw new Error(`${tool} has no publisher instructions`)
      await shell.openExternal(url)
    },
    browse: async id => {
      const product = PRODUCTS.find(candidate => candidate.id === id)
      if (!product) throw new Error(`Unknown product ${id}`)
      await shell.openExternal(product.home)
    },
  })
  installApplicationMenu(window, async () => {
    const stopped = await presence.stop()
    if (!stopped.ok) throw new Error(stopped.error.reason)
  })

  manageLifetime(window, async () => {
    metrics.dispose()
    await Promise.all([setup.dispose(), sessions.dispose(), presence.dispose(), updates?.dispose()])
  })
  presence.watch()
  const helper = presence.restore()
  if (onTrial) {
    await passTrial({ window, drawn: drawn.promise, helperWorks: async () => {
      const started = await helper
      if (preferences.current.enabled && !started.ok) throw new PlainError(`The helper of this version didn't start (${started.error.code})`)
    } })
    proven.resolve(true)
  } else {
    window.once("ready-to-show", () => window.show())
  }
  metrics.opened()
  const restored = realms.restore(preferences.current.products)
  if (!onTrial) await openLocalPage(window)
  updates?.watch()
  await restored
}

async function createUpdates(host: AgentHost, publish: (event: HostEvent) => void): Promise<Updates> {
  const layout = currentLayout(currentChannel)
  const store = createBundleStore()
  // Packaging puts this file into the program, where its integrity check covers it.
  const trust = releaseTrustSchema.parse(JSON.parse(await readFile(join(import.meta.dirname, RELEASE_TRUST_FILE), "utf8")))
  return new Updates({
    version: app.getVersion(),
    source: new SignedReleases({ channel: currentChannel, trust, store, layout, fetch: host.fetch, cwd: host.neutralFolder }),
    store,
    publish,
    failed: (step, error) => console.error(`update ${step} failed: ${safeCause(error)}`),
  })
}

/** Nothing is sent until this computer names a destination. A wrong one is the same as none. */
function createTracking(proven: Promise<unknown>): HttpTracking | undefined {
  try {
    const address = trackingAddress(process.env[TRACKING_VARIABLE])
    const network = ownSession(TRACKING_PARTITION)
    return address && new HttpTracking(address, async (url, init) => {
      await proven
      return network.fetch(url, { ...init, credentials: "omit", cache: "no-store" })
    })
  } catch (error) {
    console.error(error instanceof Error ? error.message : "The usage destination can't be read")
    return undefined
  }
}

/** A copy run from its source keeps its own entry, apart from an installed Workbench and from other copies. */
function startupEntry(data: string): string {
  if (app.isPackaged) return currentChannel.startupEntry
  return `${currentChannel.startupEntry}.source-${createHash("sha256").update(data).digest("hex").slice(0, 12)}`
}
