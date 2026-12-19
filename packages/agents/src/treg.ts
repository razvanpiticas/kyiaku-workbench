import { AGENT, ROW_STATUS, SETUP_ACTION, TOOL, TOOL_LABEL, type Agent, type Row } from "@workbench/contracts"
import { z } from "zod"

import { SetupFailure, unverified } from "./failure.ts"
import { findAgent } from "./find-agent.ts"
import type { AgentHost } from "./host.ts"
import type { AgentCommand } from "./process.ts"
import { requireAgent, type AgentProfile, type ToolActions, type ToolStep } from "./profile-tool.ts"
import { fetchMetadata } from "./publisher.ts"
import { runInTerminal } from "./terminal-step.ts"
import { ClaudeTreg } from "./treg-claude.ts"
import { CodexTreg } from "./treg-codex.ts"
import { sameScopes, TREG_ORIGIN, TREG_SCOPES, TREG_URL, type TregLink, type TregState } from "./treg-link.ts"

const PREREQUISITES = ["a Treg account"]
const PAID_CALLS = "Each call to a paid source costs Treg balance."
const METADATA = `${TREG_ORIGIN}/.well-known/oauth-protected-resource`
/** Taking back an unfinished connection also happens after Cancel, so it has its own limit. */
const UNDO_MS = 10_000

const metadataSchema = z.object({
  resource: z.literal(TREG_URL),
  authorization_servers: z.array(z.string()),
  scopes_supported: z.array(z.string()),
})

/** What each kind of connection may do, in the member's words. */
const PERMISSIONS: Readonly<Record<TregState["access"], readonly string[]>> = {
  limited: ["Search the catalog and its prices", "Read your balance and your own tools"],
  key: ["Uses a saved key, which can spend your Treg balance"],
  unknown: ["Workbench can't tell what this connection may do. It may be able to spend your Treg balance"],
}

/** Hosted Treg. No action calls a Treg tool, so none can cost anything. */
export const tregActions: ToolActions = {
  [SETUP_ACTION.probe]: async ({ agent, host, signal }) => {
    const command = await findAgent(agent, host, signal)
    return command ? tregRow(agent, await linkOf({ agent, host }, command).read(signal)) : tregRow(agent, NOT_CONNECTED)
  },
  [SETUP_ACTION.test]: async ({ agent, host, signal }) => {
    const state = await linkOf({ agent, host }, await requireAgent({ agent, host }, signal)).read(signal)
    if (state.status === "connected") return tregRow(agent, state)
    throw obstacle(agent, state) ?? lost(agent, state)
  },
  [SETUP_ACTION.connect]: connect,
  [SETUP_ACTION.disconnect]: async ({ agent, host, signal }) => {
    const link = linkOf({ agent, host }, await requireAgent({ agent, host }, signal))
    await link.signOut(signal)
    await link.forget(signal)
    return tregRow(agent, await link.read(signal))
  },
}

const NOT_CONNECTED: TregState = { entry: "none", status: "signedOut", access: "limited" }

async function connect(step: ToolStep): Promise<Row> {
  const { agent, host, signal, operationId, report } = step
  const link = linkOf(step, await requireAgent(step, signal))
  const before = await link.read(signal)
  // A connection that still works is used as it is.
  if (before.status === "connected") return tregRow(agent, before)
  const blocked = obstacle(agent, before)
  if (blocked) throw blocked
  await requireLimitedScopes(host, signal)
  try {
    const row = tregRow(agent, before)
    await link.connect({
      entry: before.entry,
      signal,
      openExternal: url => host.openExternal(url),
      runInTerminal: command => runInTerminal({ host, operationId, signal, row, report }, command),
    })
    const after = await link.read(signal)
    if (after.status !== "connected") throw new SetupFailure("denied", "The connection to Treg wasn't completed.", "retry")
    return tregRow(agent, after)
  } catch (error) {
    // The check that follows shows what is there if this fails too.
    await link.undo(before, AbortSignal.timeout(UNDO_MS)).catch(() => undefined)
    throw error
  }
}

/** Why Workbench can't connect while the agent's settings are like this. */
function obstacle(agent: Agent, { entry, status, access }: TregState): SetupFailure | undefined {
  if (entry === "other") {
    return new SetupFailure("unsupported", `${TOOL_LABEL[agent]} already has another server called treg. Rename that one, then retry.`, "retry")
  }
  if (entry === "elsewhere") {
    // That entry would be the one that signs in, with the permissions it names itself.
    return new SetupFailure("unsupported", `${TOOL_LABEL[agent]} takes Treg from other settings, such as a project's .mcp.json, and Workbench can't limit what those ask for. Remove Treg there, then retry.`, "retry")
  }
  if (access !== "key") return undefined
  const cause = status === "off"
    ? `Treg is turned off in ${TOOL_LABEL[agent]}, and the key saved there can spend your Treg balance.`
    : "The Treg key saved in this profile doesn't work."
  return new SetupFailure("denied", `${cause} Disconnect Treg first, then connect it again.`, "retry")
}

/** Why a connection that Connect can bring back doesn't work. */
function lost(agent: Agent, { status }: TregState): SetupFailure {
  const reason = status === "off" ? `Treg is turned off in ${TOOL_LABEL[agent]}.` : "Treg no longer accepts this connection."
  return new SetupFailure("stale", reason, "connect")
}

/** Treg publishes what it can grant. Without the two free permissions there is no connection that can't spend. */
async function requireLimitedScopes(host: AgentHost, signal: AbortSignal): Promise<void> {
  const published = metadataSchema.safeParse(parseJson(await fetchMetadata(host, METADATA, signal)))
  const offered = published.success && published.data.authorization_servers.includes(TREG_ORIGIN) ? published.data.scopes_supported : []
  if (sameScopes(offered.filter(scope => TREG_SCOPES.includes(scope)), TREG_SCOPES)) return
  throw unverified("Treg no longer offers a connection that can't spend. Nothing was connected.")
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8"))
  } catch {
    // The schema refuses it.
    return undefined
  }
}

function linkOf({ agent, host }: AgentProfile, command: AgentCommand): TregLink {
  switch (agent) {
    case AGENT.claudeCode: return new ClaudeTreg(command)
    case AGENT.codex: return new CodexTreg(command, host.version)
  }
}

function tregRow(agent: Agent, { entry, status, access }: TregState): Row {
  return {
    tool: TOOL.treg,
    status: status === "connected" ? ROW_STATUS.ready : ROW_STATUS.disconnected,
    prerequisites: PREREQUISITES,
    permissions: [...PERMISSIONS[access]],
    costs: [access === "limited" ? `${PAID_CALLS} Connecting does not authorize spending.` : PAID_CALLS],
    ...(entry === "profile" && { disconnect: removal(agent, access) }),
  }
}

function removal(agent: Agent, access: TregState["access"]): string[] {
  const profile = `Removes Treg from your ${TOOL_LABEL[agent]} profile`
  if (access === "key") return [profile, "Deletes the key saved there. You need the key to use it again"]
  return agent === AGENT.codex && process.platform !== "win32"
    ? [profile, "Keeps the sign-in in your system's password store, because other Codex profiles may use it"]
    : [profile, "Signs this profile out of Treg"]
}
