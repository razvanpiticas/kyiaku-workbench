import { createHash } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"

import { createAgents, createProfileTools, removeLeftDownloads, SETUP_INSTRUCTIONS, type AgentHost } from "@workbench/agents"
import { FIRST_PROFILE, HELPER_COMMAND, HELPER_SWITCH, toolSchema, type HostEvent, type Profile } from "@workbench/contracts"
import { HelperFolder } from "@workbench/helper/folder"
import { currentChannel } from "@workbench/packaging/channel"
import { agentPage, PRODUCTS, type Fetch } from "@workbench/products"
import { app, dialog, session as electronSession, shell, type BrowserWindow, type Session as ElectronSession } from "electron"

import { Compare } from "./application/compare.ts"
import { PageTools } from "./application/page-tools.ts"
import { Preferences } from "./application/preferences.ts"
import { Presence } from "./application/presence.ts"
import { RealmAccess } from "./application/realm-access.ts"
import { RevealChange } from "./application/reveal-change.ts"
import { Session } from "./application/session.ts"
import { Setup } from "./application/setup.ts"
import { Terminals } from "./application/terminals.ts"
import { AccessTool } from "./infrastructure/access/access-tool.ts"
import { BrowserSignIn } from "./infrastructure/access/browser-answer.ts"
import { GrantedSource } from "./infrastructure/access/granted-source.ts"
import { GrantStore } from "./infrastructure/access/grant-store.ts"
import { LiveGrants } from "./infrastructure/access/live-grants.ts"
import { ProductRoutines } from "./infrastructure/access/product-routines.ts"
import { systemVault } from "./infrastructure/access/system-vault.ts"
import { installApplicationMenu } from "./infrastructure/application-menu.ts"
import { followFullscreen } from "./infrastructure/fullscreen.ts"
import { LocalHelperLink } from "./infrastructure/helper-link.ts"
import { HelperTool } from "./infrastructure/helper-tool.ts"
import { LOCAL_ORIGIN, serveLocalPage } from "./infrastructure/local-page.ts"
import { createLoginRegistration } from "./infrastructure/login-registration.ts"
import { createMainWindow, openLocalPage } from "./infrastructure/main-window.ts"
import { startProgram } from "./infrastructure/pty.ts"
import { SessionLinks, type SessionServer } from "./infrastructure/session/session-links.ts"
import { FileSettingsStore } from "./infrastructure/settings-store.ts"
import { shellEnvironment } from "./infrastructure/shell-environment.ts"
import { SiteDebuggers } from "./infrastructure/views/debugger.ts"
import { RecordOverlay } from "./infrastructure/views/overlay.ts"
import { ProductRecords } from "./infrastructure/views/product-records.ts"
import { RealmMemberships } from "./infrastructure/views/realm-memberships.ts"
import { RealmViews } from "./infrastructure/views/realm-view.ts"
import { Bridge } from "./presentation/bridge.ts"
import { registerIpc, sendEvent } from "./presentation/ipc.ts"

/** Publisher metadata and downloads stay apart from every product's browser storage. */
const PUBLISHER_PARTITION = "publishers"
/** Requests for an agent's access to a product stay apart from the member's sign-in on its site. */
const ACCESS_PARTITION = "agent-access"

export async function startDesktop(): Promise<void> {
  app.setName(currentChannel.productName)
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  try {
    await app.whenReady()
    await compose()
  } catch (error) {
    dialog.showErrorBox(`${currentChannel.productName} couldn't start`, error instanceof Error ? error.message : String(error))
    app.exit(1)
  }
}

async function compose(): Promise<void> {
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
  const publishers = electronSession.fromPartition(PUBLISHER_PARTITION)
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
    new FileSettingsStore(join(data, "settings.json")),
    {
      publish: settings => publish({ type: "settings", settings }),
      failed: error => console.error(`saving settings failed: ${safeCause(error)}`),
    },
  )
  const access = createAgentAccess(join(data, "access"), electronSession.fromPartition(ACCESS_PARTITION))
  const program = { file: process.execPath, args: app.isPackaged ? [] : [app.getAppPath()] }
  const helperArgs = (command: string) => [...program.args, HELPER_SWITCH, command, `--user-data-dir=${data}`]
  const presence = new Presence({
    name: hostname(),
    version: app.getVersion(),
    consent: preferences,
    registration: createLoginRegistration({
      name: startupEntry(data),
      label: `${currentChannel.productName} background routines`,
      file: program.file,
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
  const agents = createAgents(host)
  const setup = new Setup({
    device: preferences.current.deviceId,
    tools: [
      ...agents,
      ...createProfileTools(host),
      new HelperTool({ ...program, version: app.getVersion(), cwd: neutralFolder }, presence),
      ...createAccessTools(access),
    ],
    publish,
    log: {
      failure: ({ operationId, tool, action, error }) =>
        console.error(`setup ${action} ${tool} ${operationId} failed: ${safeCause(error)}`),
    },
  })
  const views = new RealmViews(window, PRODUCTS)
  const realms = new RealmAccess({
    products: PRODUCTS.map(({ id, label }) => ({ id, label })),
    views,
    memberships: new RealmMemberships(PRODUCTS),
    listener: {
      publish: state => publish({ type: "sites", ...state }),
      keep: products => preferences.keep(products),
      failed: (product, step, error) => console.error(`${step} the ${product} session failed: ${safeCause(error)}`),
    },
  })
  const reveals = new RevealChange({
    realms,
    records: new ProductRecords(PRODUCTS),
    marks: new RecordOverlay(views, error => console.error(`outlining a record failed: ${safeCause(error)}`)),
    publish,
    failed: (product, error) => console.error(`asking ${product} about a record failed: ${safeCause(error)}`),
  })

  const links = new SessionLinks({
    folder: join(data, "sessions"),
    program,
    server: profile => serveSession(profile, { access, realms, reveals, views }),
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
      if (current.exitCode === undefined) reveals.clear()
      publish({ type: "session", session: current })
    },
    observed: (profile, row) => setup.observe(profile, row),
    log: { failure: ({ agent, error }) => console.error(`${agent} session failed: ${safeCause(error)}`) },
  })

  registerIpc({
    window,
    origin: LOCAL_ORIGIN,
    computer: hostname(),
    setup,
    preferences,
    presence,
    realms,
    reveals,
    session,
    terminals,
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
  installApplicationMenu()

  manageLifetime(window, async () => {
    await Promise.all([setup.dispose(), session.dispose(), presence.dispose()])
    await access.grants.settled()
  })
  presence.watch()
  void presence.refresh()
  const restored = realms.restore(preferences.current.products)
  await openLocalPage(window)
  await restored
}

interface AgentAccessLine {
  readonly grants: LiveGrants
  readonly fetch: Fetch
  readonly version: string
}

/** What every use of an agent's access shares: its grants, and requests that carry nothing of the member's sign-ins. */
function createAgentAccess(folder: string, network: ElectronSession): AgentAccessLine {
  const store = new GrantStore(folder, systemVault, error => console.error(`reading an agent's access failed: ${safeCause(error)}`))
  return {
    grants: new LiveGrants(store),
    fetch: (url, init) => network.fetch(String(url), { ...init, credentials: "omit", cache: "no-store" }),
    version: app.getVersion(),
  }
}

interface SessionParts {
  readonly access: AgentAccessLine
  readonly realms: RealmAccess
  readonly reveals: RevealChange
  readonly views: RealmViews
}

/** The tools of one session: the page the member sees, and the products its own agent has access to. */
function serveSession(profile: Profile, { access, realms, reveals, views }: SessionParts): SessionServer {
  const sources = PRODUCTS.flatMap(({ agentAccess, ...product }) => agentAccess ? [new GrantedSource({
    ...access,
    product: { ...product, agentAccess },
    profile,
    failed: (product, error) => console.error(`using ${product} for an agent failed: ${safeCause(error)}`),
  })] : [])
  const pages = new PageTools({
    realms,
    drivers: new SiteDebuggers(views),
    reveals,
    findPage: webUrl => agentPage(PRODUCTS, webUrl),
    log: { failure: error => console.error(`using a page for an agent failed: ${safeCause(error)}`) },
  })
  const bridge = new Bridge({
    version: access.version,
    pages,
    compare: new Compare(sources, change => pages.saved(change)),
    failed: error => console.error(`a session's tools failed: ${safeCause(error)}`),
  })
  const unwatch = access.grants.watch(({ profile: { agent }, product }) => {
    if (agent !== profile.agent) return
    sources.find(source => source.product === product)?.forget()
    bridge.toolsChanged()
  })
  return {
    serve: caller => bridge.serve(caller),
    close: () => {
      unwatch()
      return bridge.close()
    },
  }
}

/** The products an agent can get its own access to. Their sign-ins share one browser, so only one waits at a time. */
function createAccessTools(access: AgentAccessLine): AccessTool[] {
  const deps = { ...access, browser: new BrowserSignIn(), openExternal: (url: string) => shell.openExternal(url) }
  return PRODUCTS.flatMap(({ id, agentAccess }) => agentAccess ? [new AccessTool(toolSchema.parse(id), agentAccess, deps)] : [])
}

/** A copy run from its source keeps its own entry, apart from an installed Workbench and from other copies. */
function startupEntry(data: string): string {
  if (app.isPackaged) return currentChannel.startupEntry
  return `${currentChannel.startupEntry}.source-${createHash("sha256").update(data).digest("hex").slice(0, 12)}`
}

/** Names an error for the log without its message, which can hold paths and account names. */
function safeCause(error: unknown): string {
  if (!(error instanceof Error)) return "unknown"
  return "code" in error && typeof error.code === "string" ? error.code : error.name
}

/** Keeps one copy open, and ends running installers, sign-ins, agents and helper starts before the program leaves. */
function manageLifetime(window: BrowserWindow, dispose: () => Promise<unknown>): void {
  let leaving = false
  let stopped = false
  let reopening = false
  app.on("window-all-closed", () => app.quit())
  app.on("before-quit", event => {
    if (stopped) return
    event.preventDefault()
    if (leaving) return
    leaving = true
    void dispose().finally(() => {
      stopped = true
      app.quit()
    })
  })
  app.on("second-instance", () => {
    if (leaving) {
      // This copy has no window to show any more, so a new one starts as soon as it is gone.
      if (!reopening) app.relaunch()
      reopening = true
      return
    }
    if (window.isMinimized()) window.restore()
    window.focus()
  })
}
