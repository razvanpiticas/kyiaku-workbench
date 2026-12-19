import { z } from "zod"

export const AGENT = {
  claudeCode: "claude-code",
  codex: "codex",
} as const
export type Agent = (typeof AGENT)[keyof typeof AGENT]

export const TOOL = {
  ...AGENT,
  last30days: "last30days",
  treg: "treg",
  routines: "background-routines",
  /** The selected agent's own access to a product. The member's website sign-in is separate. */
  mentat: "mentat",
  fuseki: "fuseki",
} as const
export type Tool = (typeof TOOL)[keyof typeof TOOL]

export const TOOL_LABEL: Readonly<Record<Tool, string>> = {
  [TOOL.claudeCode]: "Claude Code",
  [TOOL.codex]: "Codex",
  [TOOL.last30days]: "last30days",
  [TOOL.treg]: "Treg",
  [TOOL.routines]: "Background routines",
  [TOOL.mentat]: "Mentat",
  [TOOL.fuseki]: "Fuseki",
}

export const SETUP_ACTION = {
  probe: "probe",
  preview: "preview",
  install: "install",
  signIn: "signIn",
  connect: "connect",
  enable: "enable",
  test: "test",
  disconnect: "disconnect",
  cancel: "cancel",
} as const
export type SetupAction = (typeof SETUP_ACTION)[keyof typeof SETUP_ACTION]

export const agentSchema = z.enum(AGENT)
export const toolSchema = z.enum(TOOL)
export const setupActionSchema = z.enum(SETUP_ACTION)

/** The profile the member's own shell selects. Workbench never renames or moves it. */
export const DEFAULT_PROFILE_ID = "default"

export const profileSchema = z.strictObject({
  agent: agentSchema,
  profileId: z.literal(DEFAULT_PROFILE_ID),
})
export type Profile = z.infer<typeof profileSchema>

/** Used until the member picks an agent. Nothing is saved or started for it. */
export const FIRST_PROFILE: Profile = { agent: AGENT.claudeCode, profileId: DEFAULT_PROFILE_ID }

export const planSchema = z.strictObject({
  id: z.uuid(),
  publisher: z.string().min(1),
  source: z.url({ protocol: /^https$/ }),
  version: z.string().min(1),
  os: z.string().min(1),
  arch: z.string().min(1),
  prerequisites: z.array(z.string()),
  changes: z.array(z.string()).min(1),
  /** The SHA-256 of the download, or the commit of a tool that comes from a repository. */
  digest: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/),
})
export type Plan = z.infer<typeof planSchema>

/** One of the ways an agent itself offers to sign in. */
export const signInMethodSchema = z.strictObject({
  id: z.string().regex(/^[a-z]+$/),
  label: z.string().min(1),
})
export type SignInMethod = z.infer<typeof signInMethodSchema>

export const ROW_STATUS = {
  checking: "checking",
  missing: "missing",
  installed: "installed",
  disconnected: "disconnected",
  working: "working",
  ready: "ready",
  failed: "failed",
  cancelled: "cancelled",
} as const
export type RowStatus = (typeof ROW_STATUS)[keyof typeof ROW_STATUS]

export const rowSchema = z.strictObject({
  tool: toolSchema,
  status: z.enum(ROW_STATUS),
  version: z.string().optional(),
  accountLabel: z.string().optional(),
  prerequisites: z.array(z.string()),
  progress: z.number().min(0).max(1).optional(),
  plan: planSchema.optional(),
  /** Present when the member has to choose how to sign in. */
  signInMethods: z.array(signInMethodSchema).min(2).optional(),
  /** The terminal in which the agent asks the member something during this step. */
  terminal: z.uuid().optional(),
  /** Whether an installed research tool can research, or what it is missing. */
  research: z.string().optional(),
  /** Whether Mentat's world scanner could use it, which is a separate question. */
  scanner: z.string().optional(),
  /** What the connection lets the agent do. */
  permissions: z.array(z.string()).min(1).optional(),
  /** What can cost money once the tool is used. */
  costs: z.array(z.string()).min(1).optional(),
  /** What Disconnect changes in this profile. Missing when Workbench has nothing to remove. */
  disconnect: z.array(z.string()).min(1).optional(),
})
export type Row = z.infer<typeof rowSchema>

export const failureSchema = z.strictObject({
  code: z.enum(["cancelled", "denied", "unsupported", "invalid", "timeout", "offline", "uncertain", "stale"]),
  reason: z.string().min(1),
  recovery: z.enum(["retry", "connect", "signIn", "instructions", "review"]),
})
export type Failure = z.infer<typeof failureSchema>

export type Result<T> = { ok: true, value: T } | { ok: false, error: Failure }

export const setupRequestSchema = z.strictObject({
  profile: profileSchema,
  tool: toolSchema,
  operationId: z.uuid(),
  action: setupActionSchema,
  planId: z.uuid().optional(),
  signInMethod: signInMethodSchema.shape.id.optional(),
})
export type SetupRequest = z.infer<typeof setupRequestSchema>

/** What the row needs next once its tool's actual state is known. */
export function nextAction(row: Row): "install" | "signIn" | "enable" | "connect" | "test" | undefined {
  switch (row.status) {
    case ROW_STATUS.checking:
    case ROW_STATUS.working:
      return undefined
    case ROW_STATUS.ready:
      return "test"
    case ROW_STATUS.disconnected:
      return "connect"
    case ROW_STATUS.missing:
      return "install"
    case ROW_STATUS.installed:
      return afterInstall(row.tool)
    case ROW_STATUS.cancelled:
    case ROW_STATUS.failed:
      // A hosted tool has an account name only while its access is there.
      if (connects(row.tool)) return row.accountLabel === undefined ? "connect" : "test"
      return row.version === undefined ? "install" : afterInstall(row.tool)
  }
}

/** Hosted tools have nothing to install. */
function connects(tool: Tool): boolean {
  return tool === TOOL.treg || tool === TOOL.mentat || tool === TOOL.fuseki
}

function afterInstall(tool: Tool) {
  switch (tool) {
    case TOOL.claudeCode:
    case TOOL.codex:
      return "signIn"
    case TOOL.routines:
      return "enable"
    case TOOL.last30days:
    case TOOL.treg:
    case TOOL.mentat:
    case TOOL.fuseki:
      return "test"
  }
}
