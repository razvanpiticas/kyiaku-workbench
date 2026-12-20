import { createHash } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"

import { createAgentTools, removeLeftDownloads, SETUP_INSTRUCTIONS, type AgentHost } from "@workbench/agents"
import { FIRST_PROFILE, HELPER_COMMAND, HELPER_SWITCH, RELEASE_TRUST_FILE, releaseTrustSchema, type HostEvent } from "@workbench/contracts"
import { HelperFolder } from "@workbench/helper/folder"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"
import { PRODUCTS } from "@workbench/products"
import { app, dialog, shell } from "electron"

import { Approval } from "./application/approval.ts"
import { Closing } from "./application/closing.ts"
import { Metrics } from "./application/metrics.ts"
import { Preferences } from "./application/preferences.ts"
import { Presence } from "./application/presence.ts"
import { RealmAccess } from "./application/realm-access.ts"
import { Restart } from "./application/restart.ts"
import { RevealChange } from "./application/reveal-change.ts"
import { Session } from "./application/session.ts"
import { Setup } from "./application/setup.ts"
import { Terminals } from "./application/terminals.ts"
import { Updates } from "./application/updates.ts"
import { createAccessTools, createAgentAccess, createConnections, unansweredDeletes } from "./composition/agent-access.ts"
import { serveSession } from "./composition/session-server.ts"
import { ProductRoutines } from "./infrastructure/access/product-routines.ts"
import { SentDeletes } from "./infrastructure/access/sent-deletes.ts"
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
import { startProgram } from "./infrastructure/pty.ts"
import { PlainError, safeCause } from "./infrastructure/safe-cause.ts"
import { SessionLinks } from "./infrastructure/session/session-links.ts"
import { FileSettingsStore, SETTINGS_FILE } from "./infrastructure/settings-store.ts"
import { shellEnvironment } from "./infrastructure/shell-environment.ts"
import { SignedReleases } from "./infrastructure/signed-releases.ts"
import { HttpTracking, pseudonym, trackingAddress, TRACKING_VARIABLE } from "./infrastructure/tracking.ts"
import { isOnTrial, passTrial } from "./infrastructure/trial.ts"
import { createBundleStore, installedProgram, restartWorkbench } from "./infrastructure/updater.ts"
import { RecordOverlay } from "./infrastructure/views/overlay.ts"
import { ProductRecords } from "./infrastructure/views/product-records.ts"
import { RealmMemberships } from "./infrastructure/views/realm-memberships.ts"
import { RealmViews } from "./infrastructure/views/realm-view.ts"
import { registerIpc, sendEvent } from "./presentation/ipc.ts"

/** Publisher metadata and downloads stay apart from every product's browser storage. */
const PUBLISHER_PARTITION = "publishers"
/** Requests for an agent's access to a product stay apart from the member's sign-in on its site. */
const ACCESS_PARTITION = "agent-access"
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
  // Agents ask to trust the home folder on every start, so a session gets a folder of its own.
  const sessionFolder = join(data, "workspace")
  for (const folder of [neutralFolder, sessionFolder]) await mkdir(folder, { recursive: true })

  serveLocalPage(join(import.meta.dirname, "..", "renderer"))
  const window = createMainWindow(join(import.meta.dirname, "..", "preload", "index.cjs"))
  const publish = (event: HostEvent) => sendEvent(window, event)
  followFullscreen(window, fullscreen => publish({ type: "window", fullscreen }))

  const terminals = new Terminals(startProgram, (terminal, data) => publish({ type: "output", terminal, data }))
  const publishers = ownSession(PUBLISHER_PARTITION)
  const host: AgentHost = {
    environment: signal => shellEnvironment(neutralFolder, signal),
    fetch: (url, { signal }) => publishers.fetch(url, { signal, credentials: "omit", cache: "no-store" }),
    terminal: (id, command, signal) => terminals.run(id, command, signal),
    openExternal: url => shell.openExternal(url),
    neutralFolder,
    downloadFolder: join(data, "downloads"),
    version: app.getVersion(),
    productServers: PRODUCTS.map(({ toolServer }) => toolServer),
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
  const access = await createAgentAccess(join(data, "access"), ownSession(ACCESS_PARTITION), proven.promise)
  const connections = createConnections(access, publish)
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
    routines: PRODUCTS.flatMap(({ id, label, agentAccess }) => agentAccess ? [new ProductRoutines({ id, label, agentAccess }, {
      ...access,
      profile: () => preferences.current.selected ?? FIRST_PROFILE,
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
      ...createAccessTools(access),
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
  const views = new RealmViews(window, PRODUCTS)
  const memberships = new RealmMemberships(PRODUCTS, (product, account) => metrics.member(product, account))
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
  const reveals = new RevealChange({
    realms,
    records: new ProductRecords(PRODUCTS),
    marks: new RecordOverlay(views, error => console.error(`outlining a record failed: ${safeCause(error)}`)),
    measures: metrics,
    publish,
    failed: (product, error) => console.error(`asking ${product} about a record failed: ${safeCause(error)}`),
  })

  const approval: Approval = new Approval({
    publish: current => {
      publish({ type: "approval", ...(current && { approval: current }) })
      closing.follow()
    },
    now: () => Date.now(),
    log: { failure: error => console.error(`an approved delete failed: ${safeCause(error)}`) },
  })
  const closing = new Closing({ approval, now: () => Date.now(), publish })
  const sent = await SentDeletes.load(join(data, "sent-deletes.json"), new Date(), error => console.error(`keeping an approved delete failed: ${safeCause(error)}`))
  const links = new SessionLinks({
    folder: join(data, "sessions"),
    program,
    server: profile => serveSession(profile, { access, realms, reveals, views, memberships, approval, sent, metrics }),
    failed: error => console.error(`a session link failed: ${safeCause(error)}`),
  })
  await links.clear()
  const session = new Session({
    agents,
    terminals,
    tools: links,
    preferences,
    folder: sessionFolder,
    publish: current => {
      metrics.session(current)
      if (current.exitCode === undefined) reveals.begin(current.id)
      publish({ type: "session", session: current })
    },
    observed: (profile, row) => setup.observe(profile, row),
    log: { failure: ({ agent, step, error }) => console.error(`${agent} ${step} failed: ${safeCause(error)}`) },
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
    version: app.getVersion(),
    updates,
    closing,
    restart: new Restart({ session, reveals, approval, setup, presence, restart: restartWorkbench }),
    drawn: () => drawn.resolve(true),
    session,
    terminals,
    worked: () => metrics.worked(),
    approval,
    connections,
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

  manageLifetime(window, {
    mayClose: () => closing.request(),
    dispose: async () => {
      metrics.dispose()
      sent.leave()
      await Promise.all([setup.dispose(), session.dispose(), presence.dispose(), approval.dispose(), updates?.dispose()])
      await access.grants.settled()
    },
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
  approval.resume(unansweredDeletes(sent, access))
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
