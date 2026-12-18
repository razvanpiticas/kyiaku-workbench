import { mkdir } from "node:fs/promises"
import { hostname } from "node:os"
import { join } from "node:path"

import { createAgentTools, removeLeftDownloads, SETUP_INSTRUCTIONS, type AgentHost } from "@workbench/agents"
import type { HostEvent } from "@workbench/contracts"
import { currentChannel } from "@workbench/packaging/channel"
import { PRODUCTS } from "@workbench/products"
import { app, dialog, session, shell, type BrowserWindow } from "electron"

import { Preferences } from "./application/preferences.ts"
import { RealmAccess } from "./application/realm-access.ts"
import { Setup } from "./application/setup.ts"
import { installApplicationMenu } from "./infrastructure/application-menu.ts"
import { HelperTool } from "./infrastructure/helper-tool.ts"
import { LOCAL_ORIGIN, serveLocalPage } from "./infrastructure/local-page.ts"
import { createMainWindow, openLocalPage } from "./infrastructure/main-window.ts"
import { FileSettingsStore } from "./infrastructure/settings-store.ts"
import { shellEnvironment } from "./infrastructure/shell-environment.ts"
import { RealmViews } from "./infrastructure/views/realm-view.ts"
import { registerIpc, sendEvent } from "./presentation/ipc.ts"

/** Publisher metadata and downloads stay apart from every product's browser storage. */
const PUBLISHER_PARTITION = "publishers"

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
    tools: [...createAgentTools(host), helper],
    publish,
    log: {
      failure: ({ operationId, tool, action, error }) =>
        console.error(`setup ${action} ${tool} ${operationId} failed: ${safeCause(error)}`),
    },
  })
  const realms = new RealmAccess(
    PRODUCTS.map(({ id, label }) => ({ id, label })),
    new RealmViews(window, PRODUCTS),
    ({ open, active }) => publish({ type: "sites", open, ...(active !== undefined && { active }) }),
  )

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
  })
  installApplicationMenu()

  manageLifetime(window, setup)
  await openLocalPage(window)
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
