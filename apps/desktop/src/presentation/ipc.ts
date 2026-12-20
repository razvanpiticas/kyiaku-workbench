import {
  boundsSchema, CHANNEL, decisionSchema, deviceActionSchema, linkSchema, productIdSchema, profileSchema, restartEffectSchema, setupRequestSchema,
  terminalAcknowledgeSchema, terminalInputSchema, terminalResizeSchema, toolSchema,
  type HostEvent, type Tool,
} from "@workbench/contracts"
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron"
import { z } from "zod"

import type { Approval } from "../application/approval.ts"
import type { Closing } from "../application/closing.ts"
import type { Connections } from "../application/connections.ts"
import type { Preferences } from "../application/preferences.ts"
import type { Presence } from "../application/presence.ts"
import type { RealmAccess } from "../application/realm-access.ts"
import type { Restart } from "../application/restart.ts"
import type { RevealChange } from "../application/reveal-change.ts"
import type { Session } from "../application/session.ts"
import type { Setup } from "../application/setup.ts"
import type { Terminals } from "../application/terminals.ts"
import type { Updates } from "../application/updates.ts"

interface IpcDependencies {
  readonly window: BrowserWindow
  readonly origin: string
  readonly computer: string
  readonly setup: Setup
  readonly preferences: Preferences
  readonly presence: Presence
  readonly realms: RealmAccess
  readonly reveals: RevealChange
  readonly version: string
  /** Missing in a copy that can't update itself. */
  readonly updates: Updates | undefined
  readonly restart: Restart
  readonly closing: Closing
  /** Called once the window shows the state it was sent. */
  readonly drawn: () => void
  readonly session: Session
  readonly terminals: Terminals
  readonly approval: Approval
  readonly connections: Connections
  /** False when the page that asks gets no input and is about to be replaced. */
  readonly getsInput: () => Promise<boolean>
  /** The member typed into a terminal, or decided about something the agent asked for. */
  readonly worked: () => void
  readonly openInstructions: (tool: Tool) => Promise<void>
  readonly openLink: (url: string) => Promise<void>
  /** Opens a product in the member's own browser. */
  readonly browse: (product: string) => Promise<void>
}

/** Connects the trusted window's named operations to the use cases. */
export function registerIpc(deps: IpcDependencies): void {
  const { window, setup, preferences, presence, realms, reveals, updates, session, terminals, approval } = deps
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
  handle(CHANNEL.defer, nothing, async () => {
    // Whoever postpones setup wants no agent, not even one that is about to start.
    await session.cancelStart()
    return preferences.defer()
  })
  handle(CHANNEL.start, profileSchema, profile => session.start(profile))
  handle(CHANNEL.cancelStart, nothing, () => session.cancelStart())
  handle(CHANNEL.writeInput, terminalInputSchema, ({ terminal, data }) => {
    terminals.write(terminal, data)
    deps.worked()
  })
  handle(CHANNEL.resize, terminalResizeSchema, ({ terminal, size }) => terminals.resize(terminal, size))
  handle(CHANNEL.acknowledge, terminalAcknowledgeSchema, ({ terminal, characters }) => terminals.acknowledge(terminal, characters))
  handle(CHANNEL.openLink, linkSchema, url => deps.openLink(url))
  handle(CHANNEL.enlarge, z.boolean(), large => preferences.enlarge(large))
  handle(CHANNEL.fullscreen, z.boolean(), on => window.setFullScreen(on))
  handle(CHANNEL.instructions, toolSchema, tool => deps.openInstructions(tool))
  handle(CHANNEL.helper, deviceActionSchema, action => presence.run(action))
  handle(CHANNEL.signIn, productIdSchema, product => realms.signIn(product))
  handle(CHANNEL.open, productIdSchema, product => realms.open(product))
  handle(CHANNEL.reload, productIdSchema, product => realms.reload(product))
  handle(CHANNEL.home, productIdSchema, product => realms.home(product))
  handle(CHANNEL.browse, productIdSchema, product => deps.browse(product))
  handle(CHANNEL.dismissHeld, productIdSchema, product => realms.dismissHeld(product))
  handle(CHANNEL.place, boundsSchema.nullable(), bounds => realms.place(bounds ?? undefined))
  handle(CHANNEL.show, z.uuid(), operationId => reveals.choose(operationId))
  handle(CHANNEL.join, z.boolean(), visible => reveals.join(visible))
  handle(CHANNEL.retryUpdate, nothing, () => supported(updates).retry())
  handle(CHANNEL.restart, z.array(restartEffectSchema), accepted => {
    supported(updates)
    return deps.restart.request(accepted)
  })
  handle(CHANNEL.close, nothing, () => window.close())
  handle(CHANNEL.stay, nothing, () => deps.closing.stay())
  handle(CHANNEL.drawn, nothing, () => deps.drawn())
  handle(CHANNEL.decide, decisionSchema, decision => {
    approval.decide(decision)
    deps.worked()
  })
  handle(CHANNEL.ready, nothing, async () => {
    // The page shows no control before it knows the settings, so nobody presses one that can't react.
    if (!await deps.getsInput()) return
    send({ type: "computer", name: deps.computer, products: [...realms.products] })
    send({ type: "window", fullscreen: window.isFullScreen() })
    send({ type: "settings", settings: preferences.current })
    for (const row of setup.replay()) send(row)
    if (session.latest) send({ type: "session", session: session.latest })
    if (approval.current) send({ type: "approval", approval: approval.current })
    send(deps.closing.state)
    send(presence.state)
    send(updates?.state ?? { type: "update", version: deps.version })
    send(deps.connections.state)
    send({ type: "sites", ...realms.state })
    send(reveals.state)
  })
}

function supported(updates: Updates | undefined): Updates {
  if (!updates) throw new Error("This copy of Workbench can't update itself")
  return updates
}

export function sendEvent(window: BrowserWindow, event: HostEvent): void {
  if (!window.isDestroyed()) window.webContents.send(CHANNEL.event, event)
}

function requireTrustedSender({ senderFrame }: IpcMainInvokeEvent, window: BrowserWindow, origin: string): void {
  if (senderFrame !== window.webContents.mainFrame || senderFrame.origin !== origin) {
    throw new Error("Refused a message from an untrusted page")
  }
}
