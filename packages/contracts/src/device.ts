import { z } from "zod"

import { HELPER_PROTOCOL } from "./helper.ts"

export const deviceSchema = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1),
  protocol: z.literal(HELPER_PROTOCOL),
  version: z.string().min(1),
  /** The member agreed to background routines and the startup entry is in place. */
  enabled: z.boolean(),
  available: z.boolean(),
  lastSeenUtc: z.iso.datetime().optional(),
})
export type Device = z.infer<typeof deviceSchema>

export const DEVICE_ACTION = {
  status: "status",
  enable: "enable",
  stop: "stop",
} as const
export type DeviceAction = (typeof DEVICE_ACTION)[keyof typeof DEVICE_ACTION]

export const deviceActionSchema = z.enum(DEVICE_ACTION)
