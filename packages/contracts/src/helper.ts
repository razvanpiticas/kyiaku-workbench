import { z } from "zod"

export const HELPER_PROTOCOL = 1

/** The bundled helper's own identity. The desktop compares it with its own version before offering the helper. */
export const helperIdentitySchema = z.strictObject({
  protocol: z.literal(HELPER_PROTOCOL),
  version: z.string().min(1),
})
export type HelperIdentity = z.infer<typeof helperIdentitySchema>

/** Starts the bundled program as the helper instead of opening the window. */
export const HELPER_SWITCH = "--helper"

export const HELPER_COMMAND = {
  identity: "identity",
} as const
