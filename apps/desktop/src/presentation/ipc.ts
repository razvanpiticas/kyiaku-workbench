import {
  boundsSchema, CHANNEL, productIdSchema, profileSchema, setupRequestSchema, toolSchema,
  type HostEvent, type Tool,
} from "@workbench/contracts"
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron"
import { z } from "zod"

import type { Preferences } from "../application/preferences.ts"
import type { RealmAccess } from "../application/realm-access.ts"
import type { Setup } from "../application/setup.ts"

interface IpcDependencies {
  readonly window: BrowserWindow
  readonly origin: string
  readonly computer: string
  readonly setup: Setup
  readonly preferences: Preferences
  readonly realms: RealmAccess
  readonly openInstructions: (tool: Tool) => Promise<void>
}

/** Connects the trusted window's named operations to the use cases. */
export function registerIpc(deps: IpcDependencies): void {
  const { window, setup, preferences, realms } = deps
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
  handle(CHANNEL.instructions, toolSchema, tool => deps.openInstructions(tool))
  handle(CHANNEL.signIn, productIdSchema, product => realms.signIn(product))
  handle(CHANNEL.open, productIdSchema, product => realms.open(product))
  handle(CHANNEL.reload, productIdSchema, product => realms.reload(product))
  handle(CHANNEL.place, boundsSchema.nullable(), bounds => realms.place(bounds ?? undefined))
  handle(CHANNEL.ready, nothing, () => {
    send({ type: "computer", name: deps.computer, products: [...realms.products] })
    send({ type: "settings", settings: preferences.current })
    for (const row of setup.replay()) send(row)
    const { open, active } = realms.state
    send({ type: "sites", open, ...(active !== undefined && { active }) })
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
