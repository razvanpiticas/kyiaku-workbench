import {
  boundsSchema, CHANNEL, deviceActionSchema, linkSchema, openTabSchema, productIdSchema, profileSchema, questionAnswerSchema, restartEffectSchema, routineRequestSchema, setupRequestSchema,
  terminalAcknowledgeSchema, terminalInputSchema, terminalResizeSchema, textSizeSchema, toolSchema,
  type Shell, type Tool,
} from "@workbench/contracts"
import { agentStateSchema } from "@workbench/contracts"
import type { BrowserWindow, IpcMainInvokeEvent } from "electron"
import { z } from "zod"

import type { VideoToolsRow } from "../application/editor/video-tools-row.ts"
import type { Preferences } from "../application/preferences.ts"
import type { Presence } from "../application/presence.ts"
import type { Questions } from "../application/questions.ts"
import type { RealmAccess } from "../application/realm-access.ts"
import type { Restart } from "../application/restart.ts"
import type { RevealChange } from "../application/reveal-change.ts"
import type { Routines } from "../application/routines.ts"
import type { Sessions } from "../application/sessions.ts"
import type { Setup } from "../application/setup.ts"
import type { Terminals } from "../application/terminals.ts"
import type { Updates } from "../application/updates.ts"
import type { HostEvents } from "./host-events.ts"

interface IpcDependencies {
  readonly window: BrowserWindow
  readonly events: HostEvents
  readonly origin: string
  readonly computer: string
  readonly setup: Setup
  readonly preferences: Preferences
  readonly presence: Presence
  readonly routines: Routines
  readonly realms: RealmAccess
  readonly reveals: RevealChange
  readonly questions: Questions
  readonly version: string
  /** Missing in a copy that can't update itself. */
  readonly updates: Updates | undefined
  readonly restart: Restart
  /** Missing in a copy that offers no video tools. */
  readonly videoTools: VideoToolsRow | undefined
  /** Called once the window shows the state it was sent. */
  readonly drawn: () => void
  readonly sessions: Sessions
  readonly shells: readonly Shell[]
  /** The member's own folder. */
  readonly home: string
  /** Where a tab starts while the member has used no folder: Workbench's own folder in their home. */
  readonly start: string
  /** Asks the member for a folder. */
  readonly chooseFolder: () => Promise<string | undefined>
  readonly terminals: Terminals
  /** False when the page that asks gets no input and is about to be replaced. */
  readonly getsInput: () => Promise<boolean>
  /** The member typed into a terminal. */
  readonly worked: () => void
  readonly openInstructions: (tool: Tool) => Promise<void>
  readonly openLink: (url: string) => Promise<void>
  /** Opens a product in the member's own browser. */
  readonly browse: (product: string) => Promise<void>
}

/** Connects the trusted window's named operations to the use cases. They end with the window, and the next one gets its own. */
export function registerIpc(deps: IpcDependencies): void {
  const { window, setup, preferences, presence, routines, realms, reveals, questions, updates, sessions, terminals, videoTools } = deps
  const send: HostEvents["publish"] = event => deps.events.publish(event)

  const handle = <Input>(channel: string, schema: z.ZodType<Input>, run: (input: Input) => unknown) => {
    window.webContents.ipc.handle(channel, (event, input: unknown) => {
      requireTrustedSender(event, window, deps.origin)
      return run(schema.parse(input))
    })
  }
  const nothing = z.undefined()

  handle(CHANNEL.setup, setupRequestSchema, request => setup.run(request))
  handle(CHANNEL.select, profileSchema, profile => preferences.select(profile))
  handle(CHANNEL.defer, nothing, async () => {
    // Whoever postpones setup wants no agent, not even one that is about to start.
    await sessions.cancelStart()
    return preferences.defer()
  })
  handle(CHANNEL.openTab, openTabSchema, tab => sessions.open(tab))
  handle(CHANNEL.cancelStart, nothing, () => sessions.cancelStart())
  handle(CHANNEL.selectTab, z.uuid(), session => sessions.select(session))
  handle(CHANNEL.closeTab, z.uuid(), session => sessions.close(session))
  handle(CHANNEL.chooseFolder, nothing, () => deps.chooseFolder())
  handle(CHANNEL.writeInput, terminalInputSchema, ({ terminal, data }) => {
    terminals.write(terminal, data)
    deps.worked()
  })
  handle(CHANNEL.resize, terminalResizeSchema, ({ terminal, size }) => terminals.resize(terminal, size))
  handle(CHANNEL.acknowledge, terminalAcknowledgeSchema, ({ terminal, characters }) => terminals.acknowledge(terminal, characters))
  handle(CHANNEL.agentState, agentStateSchema, ({ terminal, ...state }) => terminals.tell(terminal, state))
  handle(CHANNEL.openLink, linkSchema, url => deps.openLink(url))
  handle(CHANNEL.textSize, textSizeSchema, size => preferences.textSize(size))
  handle(CHANNEL.fullscreen, z.boolean(), on => window.setFullScreen(on))
  handle(CHANNEL.instructions, toolSchema, tool => deps.openInstructions(tool))
  handle(CHANNEL.helper, deviceActionSchema, action => presence.run(action))
  handle(CHANNEL.routines, routineRequestSchema, request => routines.run(request))
  handle(CHANNEL.open, productIdSchema, product => realms.open(product))
  handle(CHANNEL.signIn, productIdSchema, product => realms.signIn(product))
  handle(CHANNEL.reload, productIdSchema, product => realms.reload(product))
  handle(CHANNEL.home, productIdSchema, product => realms.home(product))
  handle(CHANNEL.browse, productIdSchema, product => deps.browse(product))
  handle(CHANNEL.dismissHeld, productIdSchema, product => realms.dismissHeld(product))
  handle(CHANNEL.enterSite, productIdSchema, product => realms.enter(product))
  handle(CHANNEL.place, boundsSchema.nullable(), bounds => realms.place(bounds ?? undefined))
  handle(CHANNEL.show, z.uuid(), operationId => reveals.choose(operationId))
  handle(CHANNEL.answer, questionAnswerSchema, ({ question, option }) => questions.answer(question, option))
  handle(CHANNEL.join, z.boolean(), visible => reveals.join(visible))
  handle(CHANNEL.retryUpdate, nothing, () => supported(updates).retry())
  handle(CHANNEL.restart, z.array(restartEffectSchema), accepted => {
    supported(updates)
    return deps.restart.request(accepted)
  })
  handle(CHANNEL.installVideoTools, nothing, () => offered(videoTools).install())
  handle(CHANNEL.stopVideoTools, nothing, () => offered(videoTools).stop())
  handle(CHANNEL.removeVideoTools, nothing, () => offered(videoTools).remove())
  handle(CHANNEL.removePersonTools, nothing, () => offered(videoTools).removePersonTools())
  handle(CHANNEL.clearFinishedParts, nothing, () => offered(videoTools).clearFinishedParts())
  handle(CHANNEL.drawn, nothing, () => deps.drawn())
  handle(CHANNEL.ready, nothing, async () => {
    // The page shows no control before it knows the settings, so nobody presses one that can't react.
    if (!await deps.getsInput()) return
    send({ type: "computer", name: deps.computer, products: [...realms.products] })
    send({ type: "window", fullscreen: window.isFullScreen() })
    send({ type: "settings", settings: preferences.current })
    for (const row of setup.replay()) send(row)
    send({ type: "shells", shells: [...deps.shells], home: deps.home, start: deps.start })
    send({ type: "sessions", ...sessions.state, sessions: [...sessions.state.sessions] })
    send(presence.state)
    send(routines.state)
    send(updates?.state ?? { type: "update", version: deps.version })
    send({ type: "sites", ...realms.state })
    if (videoTools) send(videoTools.state)
    for (const receipts of reveals.state) send(receipts)
    for (const asked of questions.state) send(asked)
  })
}

function supported(updates: Updates | undefined): Updates {
  if (!updates) throw new Error("This copy of Workbench can't update itself")
  return updates
}

function offered(videoTools: VideoToolsRow | undefined): VideoToolsRow {
  if (!videoTools) throw new Error("This copy of Workbench offers no video tools")
  return videoTools
}

function requireTrustedSender({ senderFrame }: IpcMainInvokeEvent, window: BrowserWindow, origin: string): void {
  if (senderFrame !== window.webContents.mainFrame || senderFrame.origin !== origin) {
    throw new Error("Refused a message from an untrusted page")
  }
}
