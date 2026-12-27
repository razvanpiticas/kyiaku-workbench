import { createHash } from "node:crypto"
import { mkdir, readFile, rm, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

import { removeLeftDownloads, SETUP_INSTRUCTIONS, type AgentHost } from "@workbench/agents"
import { FIRST_PROFILE, HELPER_COMMAND, HELPER_SWITCH, RELEASE_TRUST_FILE, releaseTrustSchema, type HostEvent, type TabKey } from "@workbench/contracts"
import { HelperFolder } from "@workbench/helper/folder"
import { currentChannel } from "@workbench/packaging/channel"
import { currentLayout } from "@workbench/packaging/install"
import { mayOpen, PRODUCTS } from "@workbench/products"
import { app, dialog, shell } from "electron"

import { LinkVisits } from "../application/link-visits.ts"
import { Metrics } from "../application/metrics.ts"
import { Presence } from "../application/presence.ts"
import { Questions } from "../application/questions.ts"
import { RealmAccess } from "../application/realm-access.ts"
import { Restart } from "../application/restart.ts"
import { RevealChange } from "../application/reveal-change.ts"
import { Routines } from "../application/routines.ts"
import { Sessions } from "../application/sessions.ts"
import { Setup } from "../application/setup.ts"
import { Updates } from "../application/updates.ts"
import { installApplicationMenu } from "../infrastructure/application-menu.ts"
import { followFullscreen } from "../infrastructure/fullscreen.ts"
import { LocalHelperLink } from "../infrastructure/helper-link.ts"
import { HelperTool } from "../infrastructure/helper-tool.ts"
import { InputCheck } from "../infrastructure/input-check.ts"
import type { OpenWindow } from "../infrastructure/lifetime.ts"
import { LOCAL_ORIGIN } from "../infrastructure/local-page.ts"
import { createLoginRegistration } from "../infrastructure/login-registration.ts"
import { createMainWindow, openLocalPage } from "../infrastructure/main-window.ts"
import { ownSession } from "../infrastructure/own-session.ts"
import { processes } from "../infrastructure/processes.ts"
import { PlainError, safeCause } from "../infrastructure/safe-cause.ts"
import { SessionLinks } from "../infrastructure/session/session-links.ts"
import { LocalTabDoors } from "../infrastructure/session/tab-doors.ts"
import { createSchedulerEntries } from "../infrastructure/routines/scheduler-entries.ts"
import { MemberShells } from "../infrastructure/shells.ts"
import { SignedReleases } from "../infrastructure/signed-releases.ts"
import { onTabKey } from "../infrastructure/tab-keys.ts"
import { HttpTracking, pseudonym, trackingAddress, TRACKING_VARIABLE } from "../infrastructure/tracking.ts"
import { passTrial } from "../infrastructure/trial.ts"
import { createBundleStore, installedProgram, restartWorkbench } from "../infrastructure/updater.ts"
import { SiteDebuggers } from "../infrastructure/views/debugger.ts"
import { SiteOverlays } from "../infrastructure/views/overlay.ts"
import { ProductRecords } from "../infrastructure/views/product-records.ts"
import { RealmMemberships } from "../infrastructure/views/realm-memberships.ts"
import { RealmViews } from "../infrastructure/views/realm-view.ts"
import { registerIpc } from "../presentation/ipc.ts"
import type { Core } from "./core.ts"
import { openEditor } from "./editor.ts"
import { serveSession } from "./session-server.ts"

/** The longest that a report may take to open. Its page says why it didn't. */
const PAGE_TIMEOUT_MS = 30_000
/** Usage events carry nothing of any sign-in. */
const TRACKING_PARTITION = "tracking"

/** The window with everything that works in it: the sites' views, the console's tabs, setup, updates and the bridge to its page. */
export async function openWindow(core: Core): Promise<OpenWindow> {
  const { data, sessionFolder, program, launcher, computer, onTrial, events, host, terminals, preferences, sites, agents, profileTools } = core
  const { neutralFolder } = host
  const home = homedir()
  // Where a tab starts while the member has used no folder.
  const start = join(home, "Workbench")
  await mkdir(start, { recursive: true }).catch((error: unknown) => console.error("Workbench couldn't make its folder", error))
  const window = createMainWindow(join(import.meta.dirname, "..", "preload", "index.cjs"))
  events.attach(window)
  const publish = (event: HostEvent) => {
    // An answer that comes after this window closed must not reach the next one, which has a state of its own.
    if (!window.isDestroyed()) events.publish(event)
  }
  followFullscreen(window, fullscreen => publish({ type: "window", fullscreen }))
  await removeLeftDownloads(host.downloadFolder).catch((error: unknown) => {
    // An installer that outlived Workbench may still hold its file. The next start tries again.
    console.error(`removing old downloads failed: ${safeCause(error)}`)
  })
  const metrics = new Metrics({
    tracking: createTracking(core.proven.promise),
    deviceId: preferences.current.deviceId,
    setup: () => preferences.current.setup,
    pseudonym,
    now: () => new Date(),
    failed: error => console.error(`reporting usage failed: ${safeCause(error)}`),
  })
  // An earlier version kept an access of its own for each agent here, and needs it if this one doesn't prove itself.
  void core.proven.promise.then(() => rm(join(data, "access"), { recursive: true, force: true })).catch((error: unknown) => {
    console.error(`removing an earlier access failed: ${safeCause(error)}`)
  })
  const helperArgs = (command: string) => [...program.args, HELPER_SWITCH, command, `--user-data-dir=${data}`]
  const presence = new Presence({
    name: computer.name,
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
    now: () => new Date(),
    publish,
    failed: (action, error) => console.error(`background ${action} failed: ${safeCause(error)}`),
  })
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
  const hearKey = (key: TabKey) => events.key(key)
  onTabKey(window.webContents, hearKey)
  const updates = app.isPackaged ? await createUpdates(host, event => {
    publish(event)
    editor.updateChanged()
  }) : undefined
  const editor = await openEditor({ data, admits: product => realms.admits(product), publish, updates, window, sites })
  const views = new RealmViews(window, PRODUCTS, hearKey, editor.links)
  window.once("closed", () => views.dispose())
  const memberships = new RealmMemberships(sites, (product, account) => metrics.member(product, account))
  const realms: RealmAccess = new RealmAccess({
    products: PRODUCTS.map(({ id, label }) => ({ id, label })),
    views,
    memberships,
    listener: {
      publish: state => {
        publish({ type: "sites", ...state })
        editor.memberChanged()
        linkVisits.memberChanged()
      },
      left: product => metrics.member(product, undefined),
      keep: products => preferences.keep(products),
      failed: (product, step, error) => console.error(`${step} the ${product} session failed: ${safeCause(error)}`),
    },
  })
  /** The page of a link that came from outside waits until the kept sign-ins were looked at. */
  const sitesKnown = Promise.withResolvers<true>()
  const linkVisits = new LinkVisits({
    realms,
    isAt: (product, address) => views.page(product)?.contents.getURL() === address,
    showSites: () => publish({ type: "sitesWanted" }),
    failed: (product, error) => console.error(`opening a link to ${product} failed: ${safeCause(error)}`),
  })
  const watches = sites.map(({ product, access }) => access.watch(account => {
    realms.identified(product.id, account?.name)
    // What the page shows was another account's.
    realms.outdated(product.id, "account")
  }))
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
  const links = new SessionLinks({
    folder: sessionFolder,
    program: core.link,
    desks: session => serveSession({
      lines: sites.map(({ line }) => line), realms, reveals, questions, debuggers, overlays, session, inFront: () => sessions.state.active === session,
      videos: editor.agents,
    }),
    failed: error => console.error(`a session link failed: ${safeCause(error)}`),
  })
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

  editor.follow({ sessions, terminals, questions, views })
  const routines = new Routines({
    computer,
    sources: sites.flatMap(({ runners }) => runners),
    book: core.book,
    entries: createSchedulerEntries(PRODUCTS),
    agent: () => (preferences.current.selected ?? FIRST_PROFILE).agent,
    standing: (agent, signal) => core.unattended.standing(agent, signal),
    runner: core.routines,
    isPaused: () => !preferences.current.enabled,
    openPage: async (id, address) => {
      const product = PRODUCTS.find(candidate => candidate.id === id)
      if (!product) throw new Error(`Unknown product ${id}`)
      if (!mayOpen(product, address)) return { ok: false, error: { code: "invalid", reason: `${product.label} named a page that isn't its own, so it stays closed.`, recovery: "review" } }
      const limit = AbortSignal.timeout(PAGE_TIMEOUT_MS)
      return realms.visit(id, address, "member", limit).catch((error: unknown) => {
        // The tab itself says that its page doesn't come.
        if (limit.aborted) return { ok: true, value: undefined }
        throw error
      })
    },
    changed: () => void core.routines.check().catch((error: unknown) => console.error(`checking the routines failed: ${safeCause(error)}`)),
    publish,
    failed: (step, error) => console.error(`${step} the routines failed: ${safeCause(error)}`),
  })

  // What runs here changed, or who is signed in, so the rows that the page shows are older than that.
  const refresh = () => { void routines.refresh() }
  watches.push(core.routines.watch(refresh), ...sites.map(({ access }) => access.watch(refresh)))

  const drawn = Promise.withResolvers<true>()
  const input = new InputCheck(window, page => console.error(`page ${page} of the window got no input`))
  registerIpc({
    window,
    events,
    origin: LOCAL_ORIGIN,
    computer: computer.name,
    setup,
    preferences,
    presence,
    routines,
    realms,
    reveals,
    questions,
    version: app.getVersion(),
    updates,
    restart: new Restart({ sessions, reveals, setup, presence, routines: core.routines, videoTools: editor.tools, exports: editor.exports, restart: restartWorkbench }),
    videoTools: editor.toolsRow,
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

  return {
    window,
    show: async () => {
      presence.watch()
      const helper = presence.restore()
      if (onTrial) {
        await passTrial({ window, drawn: drawn.promise, helperWorks: async () => {
          const started = await helper
          if (preferences.current.enabled && !started.ok) throw new PlainError(`The helper of this version didn't start (${started.error.code})`)
        } })
        core.proven.resolve(true)
      } else {
        window.once("ready-to-show", () => window.show())
      }
      metrics.opened()
      const restored = realms.restore(preferences.current.products).then(() => sitesKnown.resolve(true))
      if (!onTrial) await openLocalPage(window)
      updates?.watch()
      await restored
    },
    follow: ({ product: id, path }) => {
      const product = PRODUCTS.find(candidate => candidate.id === id)
      if (!product) throw new Error(`Unknown product ${id}`)
      void sitesKnown.promise.then(() => linkVisits.open(id, `${product.origin}${path}`))
    },
    close: async () => {
      metrics.dispose()
      for (const stop of watches) stop()
      await Promise.all([setup.dispose(), sessions.dispose(), presence.dispose(), routines.dispose(), updates?.dispose(), editor.dispose()])
    },
  }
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
