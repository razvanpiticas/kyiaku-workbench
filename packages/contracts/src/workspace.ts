import { z } from "zod"

import { failureSchema, profileSchema, rowSchema, setupActionSchema, type Profile, type Result, type Row, type SetupRequest, type Tool } from "./setup.ts"

export const settingsSchema = z.strictObject({
  schema: z.literal(1),
  deviceId: z.uuid(),
  setup: z.enum(["new", "deferred", "continued"]),
  selected: profileSchema.optional(),
  large: z.boolean(),
  enabled: z.boolean(),
  lastSeenUtc: z.iso.datetime().optional(),
})
export type Settings = z.infer<typeof settingsSchema>

export const productIdSchema = z.string().regex(/^[a-z]+$/)

export const productSchema = z.strictObject({
  id: productIdSchema,
  label: z.string().min(1),
})
export type Product = z.infer<typeof productSchema>

export const siteSchema = z.strictObject({
  product: productIdSchema,
  load: z.enum(["loading", "ready", "failed"]),
  /** The last page the view refused to open. Mail links and blank pages have no host. */
  refused: z.strictObject({ host: z.string().min(1).optional(), signingIn: z.boolean() }).optional(),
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
  z.strictObject({ type: z.literal("sites"), open: z.array(siteSchema), active: productIdSchema.optional() }),
])
export type HostEvent = z.infer<typeof hostEventSchema>
export type RowEvent = Extract<HostEvent, { type: "row" }>

export const CHANNEL = {
  setup: "workbench:setup",
  select: "workbench:select",
  defer: "workbench:defer",
  instructions: "workbench:instructions",
  signIn: "workbench:sign-in",
  open: "workbench:open",
  reload: "workbench:reload",
  place: "workbench:place",
  ready: "workbench:ready",
  event: "workbench:event",
} as const

/** The named operations the trusted window can ask the host for. */
export interface WorkbenchBridge {
  setup(request: SetupRequest): Promise<Result<Row>>
  select(profile: Profile): Promise<Result<Settings>>
  defer(): Promise<Result<Settings>>
  instructions(tool: Tool): Promise<void>
  signIn(product: string): Promise<Result<Site>>
  open(product: string): Promise<Result<Site>>
  reload(product: string): Promise<Result<Site>>
  place(bounds: Bounds | null): Promise<void>
  /** Replays the current state, then streams changes until the returned function runs. */
  subscribe(listener: (event: HostEvent) => void): () => void
}
