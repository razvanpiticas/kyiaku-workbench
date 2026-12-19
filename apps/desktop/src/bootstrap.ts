import { mkdir } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"

import { createAgentTools, removeLeftDownloads, SETUP_INSTRUCTIONS, type AgentHost } from "@workbench/agents"
import { toolSchema, type HostEvent } from "@workbench/contracts"
import { currentChannel } from "@workbench/packaging/channel"
import { PRODUCTS } from "@workbench/products"
import { app, dialog, session, shell, type BrowserWindow, type Session } from "electron"

import { Preferences } from "./application/preferences.ts"
import { RealmAccess } from "./application/realm-access.ts"
import { Setup } from "./application/setup.ts"
import { AccessTool } from "./infrastructure/access/access-tool.ts"
import { BrowserSignIn } from "./infrastructure/access/browser-answer.ts"
import { GrantStore } from "./infrastructure/access/grant-store.ts"
import { systemVault } from "./infrastructure/access/system-vault.ts"
import { installApplicationMenu } from "./infrastructure/application-menu.ts"
import { followFullscreen } from "./infrastructure/fullscreen.ts"
import { HelperTool } from "./infrastructure/helper-tool.ts"
import { LOCAL_ORIGIN, serveLocalPage } from "./infrastructure/local-page.ts"
import { createMainWindow, openLocalPage } from "./infrastructure/main-window.ts"
import { FileSettingsStore } from "./infrastructure/settings-store.ts"
import { shellEnvironment } from "./infrastructure/shell-environment.ts"
import { RealmMemberships } from "./infrastructure/views/realm-memberships.ts"
import { RealmViews } from "./infrastructure/views/realm-view.ts"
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
  await mkdir(neutralFolder, { recursive: true })

  serveLocalPage(join(import.meta.dirname, "..", "renderer"))
  const window = createMainWindow(join(import.meta.dirname, "..", "preload", "index.cjs"))
  const publish = (event: HostEvent) => sendEvent(window, event)
  followFullscreen(window, fullscreen => publish({ type: "window", fullscreen }))

  const publishers = session.fromPartition(PUBLISHER_PARTITION)
  const host: AgentHost = {
    environment: signal => shellEnvironment(neutralFolder, signal),
    fetch: (url, { signal }) => publishers.fetch(url, { signal, credentials: "omit", cache: "no-store" }),
    openExternal: url => shell.openExternal(url),
    neutralFolder,
    downloadFolder: join(data, "downloads"),
    version: app.getVersion(),
  }
  await removeLeftDownloads(host.downloadFolder).catch((error: unknown) => {
    // An installer that outlived Workbench may still hold its file. The next start tries again.
    console.error(`removing old downloads failed: ${safeCause(error)}`)
  })
  const helper = new HelperTool({
    file: process.execPath,
    args: app.isPackaged ? [] : [app.getAppPath()],
    version: app.getVersion(),
    cwd: neutralFolder,
  })

  const preferences = await Preferences.load(
    new FileSettingsStore(join(data, "settings.json")),
    {
      publish: settings => publish({ type: "settings", settings }),
      failed: error => console.error(`saving settings failed: ${safeCause(error)}`),
    },
  )
  const setup = new Setup({
    device: preferences.current.deviceId,
    tools: [...createAgentTools(host), helper, ...createAccessTools(join(data, "access"), session.fromPartition(ACCESS_PARTITION))],
    publish,
    log: {
      failure: ({ operationId, tool, action, error }) =>
        console.error(`setup ${action} ${tool} ${operationId} failed: ${safeCause(error)}`),
    },
  })
  const realms = new RealmAccess({
    products: PRODUCTS.map(({ id, label }) => ({ id, label })),
    views: new RealmViews(window, PRODUCTS),
    memberships: new RealmMemberships(PRODUCTS),
    listener: {
      publish: state => publish({ type: "sites", ...state }),
      keep: products => preferences.keep(products),
      failed: (product, step, error) => console.error(`${step} the ${product} session failed: ${safeCause(error)}`),
    },
  })

  registerIpc({
    window,
    origin: LOCAL_ORIGIN,
    computer: hostname(),
    setup,
    preferences,
    realms,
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

  manageLifetime(window, setup)
  const restored = realms.restore(preferences.current.products)
  await openLocalPage(window)
  await restored
}

/** The products an agent can get its own access to. Their sign-ins share one browser, so only one waits at a time. */
function createAccessTools(folder: string, network: Session): AccessTool[] {
  const deps = {
    grants: new GrantStore(folder, systemVault, error => console.error(`reading an agent's access failed: ${safeCause(error)}`)),
    browser: new BrowserSignIn(),
    fetch: (url: string | URL, init?: RequestInit) => network.fetch(String(url), { ...init, credentials: "omit", cache: "no-store" }),
    openExternal: (url: string) => shell.openExternal(url),
    version: app.getVersion(),
  }
  return PRODUCTS.flatMap(({ id, agentAccess }) => agentAccess ? [new AccessTool(toolSchema.parse(id), agentAccess, deps)] : [])
}

/** Names an error for the log without its message, which can hold paths and account names. */
function safeCause(error: unknown): string {
  if (!(error instanceof Error)) return "unknown"
  return "code" in error && typeof error.code === "string" ? error.code : error.name
}

/** Keeps one copy open, and ends running installers and sign-ins before the program leaves. */
function manageLifetime(window: BrowserWindow, setup: Setup): void {
  let leaving = false
  let stopped = false
  let reopening = false
  app.on("window-all-closed", () => app.quit())
  app.on("before-quit", event => {
    if (stopped) return
    event.preventDefault()
    if (leaving) return
    leaving = true
    void setup.dispose().finally(() => {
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
