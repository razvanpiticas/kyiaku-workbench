import { z } from "zod"

import { MESSAGE_LIMITS, messagePlaceSchema } from "./console-messages.ts"
import { productIdSchema } from "./product.ts"

/** Whether the member can see a record in place. */
export const REVEAL = {
  /** Its page is being opened. */
  opening: "opening",
  /** It was outlined on the page the member sees. */
  shown: "shown",
  /** The product has no such record, or doesn't say that it has one. */
  missing: "missing",
  /** The product itself refused it. */
  denied: "denied",
  /** Several elements of the page claim to be this record. */
  ambiguous: "ambiguous",
  /** Its page is open, and nothing on it carries the record's id. */
  unmarked: "unmarked",
  /** Its page didn't open, or another one took its place. */
  failed: "failed",
} as const
export type Reveal = (typeof REVEAL)[keyof typeof REVEAL]

/** A record in the console: one that the session's agent changed, was asked to show, or listed. */
export const receiptSchema = z.strictObject({
  /** The session whose agent did it. */
  runId: z.uuid(),
  operationId: z.uuid(),
  at: messagePlaceSchema,
  /** The list it stands in. Without one it is a message of its own. */
  list: z.uuid().optional(),
  product: productIdSchema,
  /** The product's name. */
  label: z.string().min(1),
  /** Missing when nobody said which project the record belongs to. */
  project: z.string().min(1).optional(),
  title: z.string().min(1),
  /** The record's short name, such as a Fuseki item's code. */
  code: z.string().min(1).max(MESSAGE_LIMITS.code).optional(),
  /** What its list says about its state. */
  state: z.string().min(1).max(MESSAGE_LIMITS.state).optional(),
  /** What the product confirmed. Missing for a record that was only shown. */
  saved: z.strictObject({ verb: z.string().min(1), fields: z.array(z.string().min(1)) }).optional(),
  /** Missing until somebody tried to show the record. */
  reveal: z.enum(REVEAL).optional(),
  /** Why the record can't be seen in place. */
  note: z.string().min(1).optional(),
})
export type Receipt = z.infer<typeof receiptSchema>

/** The record that was opened last, whatever came of it. Every opening has a higher number than the one before. */
export const latestOpeningSchema = z.strictObject({ operationId: z.uuid(), opening: z.int().min(1) })
export type LatestOpening = z.infer<typeof latestOpeningSchema>

/** Where the console's line meets the website: the height of the outlined record's middle, from the top of the website. */
export const traceSchema = z.strictObject({ operationId: z.uuid(), product: productIdSchema, middle: z.number().min(0) })
export type Trace = z.infer<typeof traceSchema>
