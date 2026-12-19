import {
  boundsSchema, CHANNEL, deviceActionSchema, productIdSchema, profileSchema, setupRequestSchema, toolSchema,
  type HostEvent, type Tool,
} from "@workbench/contracts"
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron"
import { z } from "zod"

import type { Preferences } from "../application/preferences.ts"
import type { Presence } from "../application/presence.ts"
import type { RealmAccess } from "../application/realm-access.ts"
import type { Setup } from "../application/setup.ts"

interface IpcDependencies {
  readonly window: BrowserWindow
  readonly origin: string
  readonly computer: string
  readonly setup: Setup
  readonly preferences: Preferences
  readonly presence: Presence
  readonly realms: RealmAccess
  readonly openInstructions: (tool: Tool) => Promise<void>
  /** Opens a product in the member's own browser. */
  readonly browse: (product: string) => Promise<void>
}

/** Connects the trusted window's named operations to the use cases. */
export function registerIpc(deps: IpcDependencies): void {
  const { window, setup, preferences, presence, realms } = deps
  const send = (event: HostEvent) => sendEvent(window, event)

  const handle = <Input>(channel: string, schema: z.ZodType<Input>, run: (input: Input) => unknown) => {
    ipcMain.handle(channel, (event, input: unknown) => {
      requireTrustedSender(event, window, deps.origin)
      return run(schema.parse(input))
    })
  }
  const nothing = z.undefined()

  handle(CHANNEL.setup, setupRequestSchema, request => setup.run(request))
  handle(CHANNEL.select, profileSchema, profile => preferences.select(profile))
  handle(CHANNEL.defer, nothing, () => preferences.defer())
  handle(CHANNEL.enlarge, z.boolean(), large => preferences.enlarge(large))
  handle(CHANNEL.fullscreen, z.boolean(), on => window.setFullScreen(on))
  handle(CHANNEL.instructions, toolSchema, tool => deps.openInstructions(tool))
  handle(CHANNEL.helper, deviceActionSchema, action => presence.run(action))
  handle(CHANNEL.signIn, productIdSchema, product => realms.signIn(product))
  handle(CHANNEL.open, productIdSchema, product => realms.open(product))
  handle(CHANNEL.reload, productIdSchema, product => realms.reload(product))
  handle(CHANNEL.home, productIdSchema, product => realms.home(product))
  handle(CHANNEL.browse, productIdSchema, product => deps.browse(product))
  handle(CHANNEL.place, boundsSchema.nullable(), bounds => realms.place(bounds ?? undefined))
  handle(CHANNEL.ready, nothing, () => {
    send({ type: "computer", name: deps.computer, products: [...realms.products] })
    send({ type: "window", fullscreen: window.isFullScreen() })
    send({ type: "settings", settings: preferences.current })
    for (const row of setup.replay()) send(row)
    send(presence.state)
    send({ type: "sites", ...realms.state })
  })
}

export function sendEvent(window: BrowserWindow, event: HostEvent): void {
  if (!window.isDestroyed()) window.webContents.send(CHANNEL.event, event)
}

function requireTrustedSender({ senderFrame }: IpcMainInvokeEvent, window: BrowserWindow, origin: string): void {
  if (senderFrame !== window.webContents.mainFrame || senderFrame.origin !== origin) {
    throw new Error("Refused a message from an untrusted page")
  }
}
