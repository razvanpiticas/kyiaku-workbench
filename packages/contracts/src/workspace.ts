import { z } from "zod"

import { latestOpeningSchema, receiptSchema, traceSchema } from "./change.ts"
import { consoleListSchema, consoleQuestionSchema } from "./console-messages.ts"
import { deviceActionSchema, deviceSchema, type Device, type DeviceAction } from "./device.ts"
import { toolsStateSchema, type ToolsState } from "./editor.ts"
import type { AgentState } from "./editor.ts"
import { productIdSchema, productSchema } from "./product.ts"
import { updateEventSchema } from "./release.ts"
import type { RestartEffect } from "./restart.ts"
import { routineRowSchema, routineSourceSchema, type RoutinePlan, type RoutineRequest } from "./routines.ts"
import { agentSchema, failureSchema, profileSchema, rowSchema, setupActionSchema, type Profile, type Result, type Row, type SetupRequest, type Tool } from "./setup.ts"

/** The sizes of the terminal text, from the smallest. */
export const TEXT_SIZES = ["smallest", "smaller", "standard", "larger", "largest"] as const
export const textSizeSchema = z.enum(TEXT_SIZES)
export type TextSize = z.infer<typeof textSizeSchema>

/** Each size as a part of the standard one. The renderer's style sheet holds the same numbers. */
export const TEXT_SCALE: Readonly<Record<TextSize, number>> = { smallest: 0.85, smaller: 0.92, standard: 1, larger: 1.15, largest: 1.3 }

export const settingsSchema = z.strictObject({
  schema: z.literal(1),
  deviceId: z.uuid(),
  setup: z.enum(["new", "deferred", "continued"]),
  selected: profileSchema.optional(),
  /** Replaces the earlier on/off choice `large`, which the settings store still reads. */
  textSize: textSizeSchema.default("smallest"),
  /** The member agreed to background routines on this computer. */
  enabled: z.boolean(),
  /** Products whose sign-in this computer keeps. Workbench checks them again at every start. */
  products: z.array(productIdSchema).default([]),
  /** Where the tabs of the console started, the last one first. */
  folders: z.array(z.string().min(1)).default([]),
  /** The shell the member chose last, by its id. */
  shell: z.string().min(1).optional(),
  /** The helper's last check-in before it was turned off. While it is on, the helper records its own. */
  lastSeenUtc: z.iso.datetime().optional(),
})
export type Settings = z.infer<typeof settingsSchema>

/** A shell the member can open a tab with. */
export const shellSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  /** False for one whose agents can't be connected to Workbench, such as a Linux inside Windows. */
  connects: z.boolean(),
})
export type Shell = z.infer<typeof shellSchema>

/** A tab of the console: the member's shell, and the agent that works in it. Its terminal has the same id. */
export const sessionSchema = z.strictObject({
  id: z.uuid(),
  shell: shellSchema,
  /** Where the shell started, or where its agent works. */
  folder: z.string().min(1),
  /** Missing while the shell waits for a command. Every start of an agent is another run. */
  agent: z.strictObject({ tool: agentSchema, run: z.uuid() }).optional(),
  /** Missing while the shell runs. */
  exitCode: z.int().optional(),
})
export type Session = z.infer<typeof sessionSchema>

/** What to open in a new tab. Without a folder it is the last one, and without an agent the shell alone. */
export const openTabSchema = z.strictObject({
  folder: z.string().min(1).optional(),
  shell: z.string().min(1).optional(),
  agent: agentSchema.optional(),
})
export type OpenTab = z.infer<typeof openTabSchema>

/** What a key does with the tabs of the console, wherever the keyboard is. */
/** The keys of the console's tabs, and F6 in a site, which gives the keyboard back to the product's tab. */
export const TAB_KEY = { new: "new", next: "next", previous: "previous", close: "close", leaveSite: "leaveSite" } as const
export type TabKey = (typeof TAB_KEY)[keyof typeof TAB_KEY]
export const tabKeySchema = z.enum(TAB_KEY)

export const terminalSizeSchema = z.strictObject({
  columns: z.int().min(2).max(1000),
  rows: z.int().min(1).max(1000),
})
export type TerminalSize = z.infer<typeof terminalSizeSchema>

const MAX_INPUT = 1024 * 1024
export const terminalInputSchema = z.strictObject({ terminal: z.uuid(), data: z.string().min(1).max(MAX_INPUT) })
export const terminalResizeSchema = z.strictObject({ terminal: z.uuid(), size: terminalSizeSchema })
export const terminalAcknowledgeSchema = z.strictObject({ terminal: z.uuid(), characters: z.int().min(1) })

/** A link a program printed. Only web pages open. */
export const linkSchema = z.url({ protocol: /^https?$/ })

export const siteSchema = z.strictObject({
  product: productIdSchema,
  /**
   * Who the product sees: nobody knows while it is asked, nobody, or the member. Denied is nobody too, because the
   * product refused the account that was there. Until somebody is known, the site shows only what anyone may read.
   */
  access: z.enum(["checking", "signedOut", "member", "denied"]),
  /** Name of the account that is signed in. Missing while the product hasn't said it. */
  account: z.string().min(1).optional(),
  load: z.enum(["loading", "ready", "failed"]),
  /** The HTTP error the product answered with in place of its page. A failed load without one lost its connection. */
  status: z.int().min(400).max(599).optional(),
  /** The page that failed isn't the product's first one, so that one may still open. */
  away: z.boolean().optional(),
  /** The last page the view refused to open, by its host or its provider's name. Mail links and blank pages have neither. */
  refused: z.strictObject({ name: z.string().min(1).optional(), signingIn: z.boolean() }).optional(),
  /** A change that may have been the member's own was stopped, because an agent used the page a moment before. */
  held: z.literal(true).optional(),
})
export type Site = z.infer<typeof siteSchema>

/** Where the trusted renderer leaves room for the website, in device-independent pixels. */
export const boundsSchema = z.strictObject({
  x: z.int().min(0),
  y: z.int().min(0),
  width: z.int().min(1),
  height: z.int().min(1),
})
export type Bounds = z.infer<typeof boundsSchema>

/** The video tools on this computer. Without them, Settings doesn't name them to this member. */
const videoToolsEventSchema = z.strictObject({ type: z.literal("videoTools"), tools: toolsStateSchema.optional() })
export type VideoToolsEvent = z.infer<typeof videoToolsEventSchema>

export const hostEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("computer"), name: z.string(), products: z.array(productSchema) }),
  z.strictObject({ type: z.literal("settings"), settings: settingsSchema }),
  z.strictObject({
    type: z.literal("row"),
    profile: profileSchema,
    operationId: z.uuid(),
    action: setupActionSchema,
    row: rowSchema,
    supported: z.array(setupActionSchema),
    failure: failureSchema.optional(),
  }),
  /** Every tab of the console, in order, and the one on screen. */
  z.strictObject({ type: z.literal("sessions"), sessions: z.array(sessionSchema), active: z.uuid().optional() }),
  z.strictObject({ type: z.literal("shells"), shells: z.array(shellSchema).min(1), home: z.string().min(1), start: z.string().min(1) }),
  z.strictObject({ type: z.literal("output"), terminal: z.uuid(), data: z.string() }),
  z.strictObject({ type: z.literal("window"), fullscreen: z.boolean() }),
  z.strictObject({
    type: z.literal("sites"),
    /** One for every product, signed in or not. */
    tabs: z.array(siteSchema),
    active: productIdSchema,
    /** Why the sign-ins aren't saved for the next start. */
    unsaved: z.string().min(1).optional(),
  }),
  z.strictObject({
    type: z.literal("device"),
    action: deviceActionSchema,
    working: z.boolean(),
    /** Missing until this computer was read once. */
    device: deviceSchema.optional(),
    failure: failureSchema.optional(),
  }),
  /** Every routine the member can see in the products, in the order of the page. */
  z.strictObject({
    type: z.literal("routines"),
    sources: z.array(routineSourceSchema),
    rows: z.array(routineRowSchema),
    /** Workbench couldn't keep them for the next start. */
    unsaved: z.boolean(),
  }),
  /** The records and lists of the latest agent in one tab, oldest first. */
  z.strictObject({
    type: z.literal("receipts"), session: z.uuid(), receipts: z.array(receiptSchema), lists: z.array(consoleListSchema), latest: latestOpeningSchema.optional(),
  }),
  /** The questions of the latest agent in one tab, oldest first. */
  z.strictObject({ type: z.literal("questions"), session: z.uuid(), questions: z.array(consoleQuestionSchema) }),
  /** The one record that is outlined at this moment. Missing while the member can't see it. */
  z.strictObject({ type: z.literal("trace"), trace: traceSchema.optional() }),
  updateEventSchema,
  /** A page asked for a newer Workbench, which is ready now. The window asks the member when the restart ends something. */
  z.strictObject({ type: z.literal("restartWanted") }),
  /** A link from outside opened a page of a site, so the sites come on screen. */
  z.strictObject({ type: z.literal("sitesWanted") }),
  videoToolsEventSchema,
])
export type HostEvent = z.infer<typeof hostEventSchema>
export type RowEvent = Extract<HostEvent, { type: "row" }>
export type DeviceEvent = Extract<HostEvent, { type: "device" }>
export type RoutinesEvent = Extract<HostEvent, { type: "routines" }>

export const CHANNEL = {
  setup: "workbench:setup",
  select: "workbench:select",
  defer: "workbench:defer",
  openTab: "workbench:open-tab",
  cancelStart: "workbench:cancel-start",
  selectTab: "workbench:select-tab",
  closeTab: "workbench:close-tab",
  chooseFolder: "workbench:choose-folder",
  writeInput: "workbench:write-input",
  resize: "workbench:resize",
  acknowledge: "workbench:acknowledge",
  agentState: "workbench:agent-state",
  openLink: "workbench:open-link",
  textSize: "workbench:text-size",
  fullscreen: "workbench:fullscreen",
  instructions: "workbench:instructions",
  helper: "workbench:helper",
  routines: "workbench:routines",
  open: "workbench:open",
  signIn: "workbench:sign-in",
  reload: "workbench:reload",
  home: "workbench:home",
  browse: "workbench:browse",
  dismissHeld: "workbench:dismiss-held",
  enterSite: "workbench:enter-site",
  place: "workbench:place",
  show: "workbench:show",
  answer: "workbench:answer",
  join: "workbench:join",
  retryUpdate: "workbench:retry-update",
  restart: "workbench:restart",
  installVideoTools: "workbench:install-video-tools",
  stopVideoTools: "workbench:stop-video-tools",
  removeVideoTools: "workbench:remove-video-tools",
  removePersonTools: "workbench:remove-person-tools",
  clearFinishedParts: "workbench:clear-finished-parts",
  ready: "workbench:ready",
  drawn: "workbench:drawn",
  event: "workbench:event",
  key: "workbench:key",
} as const

/** The named operations the trusted window can ask the host for. */
export interface WorkbenchBridge {
  setup(request: SetupRequest): Promise<Result<Row>>
  select(profile: Profile): Promise<Result<Settings>>
  /** Also gives up every start that is still being checked. */
  defer(): Promise<Result<Settings>>
  /** Opens a tab with the member's shell. An agent is checked first and then started in that shell. */
  openTab(tab: OpenTab): Promise<Result<Session>>
  /** Gives up every start that is still being checked. Resolves once nothing starts any more. */
  cancelStart(): Promise<void>
  /** Brings a tab of the console to the front. */
  selectTab(session: string): Promise<void>
  /** Ends whatever runs in a tab, and takes the tab away. */
  closeTab(session: string): Promise<void>
  /** Asks the member for a folder. Nothing comes back when they chose none. */
  chooseFolder(): Promise<string | undefined>
  writeInput(terminal: string, data: string): Promise<void>
  resize(terminal: string, size: TerminalSize): Promise<void>
  /** Says how much output has been drawn, so a fast program waits for the window. */
  acknowledge(terminal: string, characters: number): Promise<void>
  /** Says what the terminal of an agent shows of it now. */
  agentState(terminal: string, state: AgentState): Promise<void>
  openLink(url: string): Promise<void>
  /** Larger or standard text in the console. */
  textSize(size: TextSize): Promise<Result<Settings>>
  fullscreen(on: boolean): Promise<void>
  instructions(tool: Tool): Promise<void>
  helper(action: DeviceAction): Promise<Result<Device>>
  /** Reads the products' routines and chooses which run on this computer. Only a question for a plan is answered with one. */
  routines(request: RoutineRequest): Promise<Result<RoutinePlan | undefined>>
  /** Selects the tab of a product. Without a sign-in it shows the site's public landing page. */
  open(product: string): Promise<Result<Site>>
  /** Selects the tab of a product, and opens the site's own sign-in there unless somebody is signed in. */
  signIn(product: string): Promise<Result<Site>>
  reload(product: string): Promise<Result<Site>>
  /** Leaves the page for the product's first one. */
  home(product: string): Promise<Result<Site>>
  /** Opens the product in the member's own browser. */
  browse(product: string): Promise<void>
  /** Puts away the message about a stopped change. */
  dismissHeld(product: string): Promise<void>
  /** Gives the keyboard to the product's page. F6 there gives it back to the window. */
  enterSite(product: string): Promise<void>
  place(bounds: Bounds | null): Promise<void>
  /** Opens the record of one receipt on its product's site and outlines it. The receipt says how it went. */
  show(operationId: string): Promise<void>
  /** Answers a question of an agent with the option that the member pressed. A question that no longer waits stays as it is. */
  answer(question: string, option: number): Promise<void>
  /** Says whether the console's end of the line is on screen, so that the website draws its part only then. */
  join(visible: boolean): Promise<void>
  /** Looks for a new release again, and downloads one that failed before. */
  retryUpdate(): Promise<void>
  /**
   * Closes Workbench and opens it again, in the new version if one is ready. Answers what that would end or leave
   * unfinished instead, unless the member accepted all of it.
   */
  restart(accepted: readonly RestartEffect[]): Promise<RestartEffect[]>
  /** Downloads the video tools, or newer ones. The state of the download comes as events. */
  installVideoTools(): Promise<void>
  /** Resolves once nothing of the download is left. */
  stopVideoTools(): Promise<void>
  removeVideoTools(): Promise<Result<ToolsState>>
  removePersonTools(): Promise<Result<ToolsState>>
  /** Removes the parts of finished videos that are kept for the next export. */
  clearFinishedParts(): Promise<Result<ToolsState>>
  /** Replays the current state, then streams changes until the returned function runs. */
  subscribe(listener: (event: HostEvent) => void): () => void
  /** Hears each key for the tabs of the console until the returned function runs, also while a site has the keyboard. */
  hearKeys(listener: (key: TabKey) => void): () => void
  /** Says that the window shows the state it was sent. A version on trial is kept only after that. */
  drawn(): Promise<void>
}
