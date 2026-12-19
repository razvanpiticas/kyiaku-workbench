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
  /** Prints the identity and ends. */
  identity: "identity",
  /** Stays available until it is stopped. */
  run: "run",
  /** Starts `run` in a new process that inherits nothing, and ends. */
  launch: "launch",
} as const

/** What a running helper does when the desktop asks. It never starts work for a caller. */
export const HELPER_REQUEST = {
  status: "status",
  stop: "stop",
} as const
export type HelperRequest = (typeof HELPER_REQUEST)[keyof typeof HELPER_REQUEST]

/** The helper's part of a device. Consent and routines are known only to the desktop and the products. */
export const helperStatusSchema = z.strictObject({
  id: z.uuid(),
  protocol: z.literal(HELPER_PROTOCOL),
  version: z.string().min(1),
  lastSeenUtc: z.iso.datetime(),
})
export type HelperStatus = z.infer<typeof helperStatusSchema>

/** 32 bytes as lower-case hex. */
const token = z.string().regex(/^[0-9a-f]{64}$/)

/** Written when the member turns the helper on. Without it the helper has no consent and ends. */
export const enrolmentSchema = z.strictObject({
  deviceId: z.uuid(),
  secret: token,
})
export type Enrolment = z.infer<typeof enrolmentSchema>

/** The four messages of one conversation, in order. Both sides prove that they hold the enrolment's secret. */
export const helperHelloSchema = z.strictObject({ protocol: z.literal(HELPER_PROTOCOL), nonce: token })
export const helperChallengeSchema = z.strictObject({ nonce: token })
export const helperRequestSchema = z.strictObject({ request: z.enum(HELPER_REQUEST), proof: token })
export const helperReplySchema = z.strictObject({ status: helperStatusSchema, proof: token })
export type HelperReply = z.infer<typeof helperReplySchema>
