import { z } from "zod"

export const METRIC_KIND = {
  /** A new installation opened for the first time. */
  installed: "installed",
  /** Setup got further than before. */
  step: "step",
  /** A member worked with an agent. One event a week. */
  active: "active",
  /** A checked agent opened in the terminal. */
  session: "session",
  /** A product confirmed a change the agent made. */
  saved: "saved",
  /** Exactly the changed record was outlined in front of the member. */
  shown: "shown",
} as const
export type MetricKind = (typeof METRIC_KIND)[keyof typeof METRIC_KIND]

/** How far setup got, in order. */
export const SETUP_STAGE = {
  opened: "opened",
  agentInstalled: "agentInstalled",
  agentReady: "agentReady",
} as const
export type SetupStage = (typeof SETUP_STAGE)[keyof typeof SETUP_STAGE]
export const SETUP_STAGES: readonly SetupStage[] = Object.values(SETUP_STAGE)

/** A SHA-256 in hex. Everything in an event that could name somebody or something is one. */
const pseudonymSchema = z.string().regex(/^[0-9a-f]{64}$/)

function eventSchema<Kind extends MetricKind>(kind: Kind) {
  return z.strictObject({
    kind: z.literal(kind),
    /** The kind and a pseudonym. A repeat has the same one and counts once. */
    eventId: z.string().regex(new RegExp(`^${kind}\\.[0-9a-f]{64}$`)),
    installation: pseudonymSchema,
    atUtc: z.iso.datetime(),
  })
}

/** The only events Workbench may send. No field can hold a text of the member, a product or an agent. */
export const metricSchema = z.discriminatedUnion("kind", [
  eventSchema(METRIC_KIND.installed),
  eventSchema(METRIC_KIND.step).extend({ stage: z.enum(SETUP_STAGE) }),
  eventSchema(METRIC_KIND.active).extend({ memberKey: pseudonymSchema }),
  eventSchema(METRIC_KIND.session),
  eventSchema(METRIC_KIND.saved).extend({ runId: pseudonymSchema }),
  eventSchema(METRIC_KIND.shown).extend({ runId: pseudonymSchema }),
])
export type Metric = z.infer<typeof metricSchema>

/** One account that used a product's agent server, named by the same key as in an `active` event. */
export const agentUseSchema = z.strictObject({ memberKey: pseudonymSchema, atUtc: z.iso.datetime() })
export type AgentUse = z.infer<typeof agentUseSchema>
