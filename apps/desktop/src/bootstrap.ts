import { createHash } from "node:crypto"
import { mkdir, readFile } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { createAgentTools, removeLeftDownloads, SETUP_INSTRUCTIONS, type AgentHost } from "@workbench/agents"
import { FIRST_PROFILE, HELPER_COMMAND, HELPER_SWITCH, RELEASE_TRUST_FILE, releaseTrustSchema, toolSchema, type HostEvent, type Profile } from "@workbench/contracts"
import { HelperFolder } from "@workbench/helper/folder"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"
import { agentPage, deletionIn, PRODUCTS, type AgentProduct, type Fetch, type ProductDescriptor, type SiteRequest } from "@workbench/products"
import { app, dialog, session as electronSession, shell, type BrowserWindow, type Session as ElectronSession } from "electron"

import { AgentDeletes } from "./application/agent-deletes.ts"
import { Approval, type Unanswered } from "./application/approval.ts"
import { Compare } from "./application/compare.ts"
import { Metrics } from "./application/metrics.ts"
import { PageTools } from "./application/page-tools.ts"
import { Preferences } from "./application/preferences.ts"
import { Presence } from "./application/presence.ts"
import { RealmAccess } from "./application/realm-access.ts"
import { RevealChange } from "./application/reveal-change.ts"
import { Restart } from "./application/restart.ts"
import { Session } from "./application/session.ts"
import { Setup } from "./application/setup.ts"
import { Terminals } from "./application/terminals.ts"
import { Updates } from "./application/updates.ts"
import { AccessTool } from "./infrastructure/access/access-tool.ts"
import { BrowserSignIn } from "./infrastructure/access/browser-answer.ts"
import { GrantedDeletions } from "./infrastructure/access/granted-deletions.ts"
import { GrantedSource } from "./infrastructure/access/granted-source.ts"
import { GrantStore } from "./infrastructure/access/grant-store.ts"
import { LiveGrants } from "./infrastructure/access/live-grants.ts"
import { ProductRoutines } from "./infrastructure/access/product-routines.ts"
import { SentDeletes } from "./infrastructure/access/sent-deletes.ts"
import { systemVault } from "./infrastructure/access/system-vault.ts"
import { installApplicationMenu } from "./infrastructure/application-menu.ts"
import { followFullscreen } from "./infrastructure/fullscreen.ts"
import { LocalHelperLink } from "./infrastructure/helper-link.ts"
import { HelperTool } from "./infrastructure/helper-tool.ts"
import { LOCAL_ORIGIN, serveLocalPage } from "./infrastructure/local-page.ts"
import { createLoginRegistration } from "./infrastructure/login-registration.ts"
import { createMainWindow, openLocalPage } from "./infrastructure/main-window.ts"
import { startProgram } from "./infrastructure/pty.ts"
import { PlainError, safeCause } from "./infrastructure/safe-cause.ts"
import { SessionLinks, type SessionServer } from "./infrastructure/session/session-links.ts"
import { FileSettingsStore, SETTINGS_FILE } from "./infrastructure/settings-store.ts"
import { shellEnvironment } from "./infrastructure/shell-environment.ts"
import { SignedReleases } from "./infrastructure/signed-releases.ts"
import { HttpTracking, pseudonym, trackingAddress, TRACKING_VARIABLE } from "./infrastructure/tracking.ts"
import { comeBack, createBundleStore, installedProgram, restartWorkbench } from "./infrastructure/updater.ts"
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
/** Usage events carry nothing of any sign-in. */
const TRACKING_PARTITION = "tracking"

/** Counts from the end of the page's load, so only a broken page needs longer. */
const DRAW_TIMEOUT_MS = 15_000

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
    await compose()
  } catch (error) {
    // The installed version is waiting to take over again, and a message would hold it back.
    if (await isOnTrial()) return leaveTrial(error)
    dialog.showErrorBox(`${currentChannel.productName} couldn't start`, error instanceof Error ? error.message : String(error))
    app.exit(1)
  }
}

/** A version that was never used before has to show that it works. */
async function isOnTrial(): Promise<boolean> {
  return installedProgram !== process.execPath && !await createBundleStore().isProven(app.getVersion())
}

function leaveTrial(error: unknown): void {
  console.error(`the first start failed: ${safeCause(error)}`)
  app.exit(1)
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
    new FileSettingsStore(join(data, SETTINGS_FILE)),
    {
      publish: settings => publish({ type: "settings", settings }),
      failed: error => console.error(`saving settings failed: ${safeCause(error)}`),
    },
  )
  const metrics = new Metrics({
    tracking: createTracking(),
    deviceId: preferences.current.deviceId,
    setup: () => preferences.current.setup,
    pseudonym,
    now: () => new Date(),
    failed: error => console.error(`reporting usage failed: ${safeCause(error)}`),
  })
  const access = await createAgentAccess(join(data, "access"), electronSession.fromPartition(ACCESS_PARTITION))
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

  const approval = new Approval({
    publish: current => publish({ type: "approval", ...(current && { approval: current }) }),
    now: () => Date.now(),
    log: { failure: error => console.error(`an approved delete failed: ${safeCause(error)}`) },
  })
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
    restart: new Restart({ session, approval, setup, presence, restart: restartWorkbench }),
    drawn: () => drawn.resolve(true),
    session,
    terminals,
    worked: () => metrics.worked(),
    approval,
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
  installApplicationMenu(async () => {
    const stopped = await presence.stop()
    if (!stopped.ok) throw new Error(stopped.error.reason)
  })

  manageLifetime(window, async () => {
    metrics.dispose()
    await Promise.all([setup.dispose(), session.dispose(), presence.dispose(), approval.dispose(), updates?.dispose()])
    await access.grants.settled()
  })
  presence.watch()
  const helper = presence.restore()
  const onTrial = await isOnTrial()
  if (onTrial) {
    await openLocalPage(window)
    await inTime(drawn.promise)
    const started = await helper
    if (preferences.current.enabled && !started.ok) throw new PlainError(`The helper of this version didn't start (${started.error.code})`)
    await createBundleStore().prove(app.getVersion())
    // Only now, so nobody starts working in a window that may have to give way.
    if (!window.isDestroyed()) window.show()
  } else {
    window.once("ready-to-show", () => window.show())
  }
  // A version on trial can be stopped at any moment, so it reaches no product before it is proven.
  approval.resume(unansweredDeletes(sent, access))
  metrics.opened()
  const restored = realms.restore(preferences.current.products)
  if (!onTrial) await openLocalPage(window)
  updates?.watch()
  await restored
}

/** A page can load and still show nothing. */
async function inTime(drawn: Promise<unknown>): Promise<void> {
  await Promise.race([drawn, delay(DRAW_TIMEOUT_MS, undefined, { ref: false }).then(() => {
    throw new PlainError("The page of this version showed nothing")
  })])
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
function createTracking(): HttpTracking | undefined {
  try {
    const address = trackingAddress(process.env[TRACKING_VARIABLE])
    const network = electronSession.fromPartition(TRACKING_PARTITION)
    return address && new HttpTracking(address, (url, init) => network.fetch(url, { ...init, credentials: "omit", cache: "no-store" }))
  } catch (error) {
    console.error(error instanceof Error ? error.message : "The usage destination can't be read")
    return undefined
  }
}

interface AgentAccessLine {
  readonly grants: LiveGrants
  readonly fetch: Fetch
  readonly version: string
}

/** What every use of an agent's access shares: its grants, and requests that carry nothing of the member's sign-ins. */
async function createAgentAccess(folder: string, network: ElectronSession): Promise<AgentAccessLine> {
  const store = new GrantStore(folder, systemVault, error => console.error(`reading an agent's access failed: ${safeCause(error)}`))
  await store.removeUnprotected()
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
  readonly memberships: RealmMemberships
  readonly approval: Approval
  readonly sent: SentDeletes
  readonly metrics: Metrics
}

interface AgentDeletionsRequest {
  readonly product: AgentProduct & { readonly id: string, readonly label: string }
  readonly profile: Profile
  readonly source: GrantedSource
  readonly sent: SentDeletes
}

function createDeletions({ product, profile, source, sent }: AgentDeletionsRequest): GrantedDeletions {
  return new GrantedDeletions({
    product, profile, source, sent, now: () => new Date(),
    unclosed: error => console.error(`closing an approved delete of ${product.id} failed: ${safeCause(error)}`),
  })
}

/** Deletes that the member approved before Workbench closed, and whose outcome nobody read. No session is needed to look them up. */
function unansweredDeletes(sent: SentDeletes, access: AgentAccessLine): Unanswered[] {
  return sent.all.flatMap(({ product: id, profile, account, project, record, code, key, sentAtUtc }) => {
    const found = PRODUCTS.find(product => product.id === id)
    if (!found?.agentAccess || !found.agentActions.deletion) return []
    const product = { ...found, agentAccess: found.agentAccess }
    const source = new GrantedSource({
      ...access, product, profile,
      used: () => undefined,
      failed: (name, error) => console.error(`looking up an approved delete of ${name} failed: ${safeCause(error)}`),
      remove: () => Promise.reject(new Error("Nothing is deleted outside a session")),
    })
    return [{
      key,
      source: createDeletions({ product, profile, source, sent }),
      review: {
        target: { project, record }, project, account: { id: account, name: account },
        // The title was never kept, so the record goes by its short name.
        record: { title: code, code, revision: "", changedAtUtc: sentAtUtc },
      },
    }]
  })
}

/** The tools of one session: the page the member sees, and the products its own agent has access to. */
function serveSession(profile: Profile, { access, realms, reveals, views, memberships, approval, sent, metrics }: SessionParts): SessionServer {
  const deletes = new AgentDeletes(approval)
  const deletions = new Map<string, GrantedDeletions>()
  const sources = PRODUCTS.flatMap(({ agentAccess, ...found }) => {
    if (!agentAccess) return []
    const product = { ...found, agentAccess }
    const source: GrantedSource = new GrantedSource({
      ...access,
      product,
      profile,
      used: account => metrics.used(product.id, account),
      failed: (name, error) => console.error(`using ${name} for an agent failed: ${safeCause(error)}`),
      remove: (target, signal) => deletes.fromTool(deletion, target, signal),
    })
    const deletion = createDeletions({ product, profile, source, sent })
    deletions.set(product.id, deletion)
    return [source]
  })
  const askMember = (product: ProductDescriptor, request: SiteRequest) => {
    const target = deletionIn(product, request)
    const deletion = deletions.get(product.id)
    return target && deletion && deletes.fromSite(deletion, target, {
      isSignedIn: async account => await memberships.account(product.id) === account,
      refresh: () => views.refresh(product.id),
    })
  }
  const pages = new PageTools({
    realms,
    drivers: new SiteDebuggers(views, askMember),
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
      deletes.close()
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

/** Keeps one copy open, and ends running installers, sign-ins, agents and helper starts before the program leaves. */
function manageLifetime(window: BrowserWindow, dispose: () => Promise<unknown>): void {
  let leaving = false
  let stopped = false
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
      comeBack()
      return
    }
    if (window.isMinimized()) window.restore()
    window.focus()
  })
}
