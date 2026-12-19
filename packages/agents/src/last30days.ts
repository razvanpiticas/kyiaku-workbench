import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { AGENT, ROW_STATUS, SETUP_ACTION, TOOL, TOOL_LABEL, type Agent, type Row } from "@workbench/contracts"

import { claudeFolder } from "./claude-code/probe.ts"
import { profileFolder } from "./codex/probe.ts"
import { homeFolder } from "./executable.ts"
import { SetupFailure, unsupported } from "./failure.ts"
import { findAgent } from "./find-agent.ts"
import { currentPlatform, osName, type Environment } from "./host.ts"
import { broken, checkEngine, findSkill, missingRuntime, PYTHON } from "./last30days-engine.ts"
import { pluginHome, RELEASE, REPOSITORY_URL } from "./last30days-plugin.ts"
import type { AgentCommand } from "./process.ts"
import { requireAgent, type AgentProfile, type ToolActions, type ToolStep } from "./profile-tool.ts"
import { ReviewedInstall, type PreparedInstall } from "./reviewed-install.ts"

const PREREQUISITES = [PYTHON, "Git"]
const DOWNLOAD_MB = 50

/** The optional research skill. A plan is reviewed for one agent and installs in that agent's profile only. */
export function last30daysActions(): ToolActions {
  const reviewed = new Map<Agent, ReviewedInstall>()
  return {
    [SETUP_ACTION.probe]: step => probe(step, step.signal),
    [SETUP_ACTION.test]: test,
    [SETUP_ACTION.preview]: step => {
      const profile = { agent: step.agent, host: step.host }
      const installation = new ReviewedInstall({
        probe: signal => probe(profile, signal),
        prepare: async signal => prepare(profile.agent, await requireAgent(profile, signal)),
      })
      reviewed.set(step.agent, installation)
      return installation.preview(step.signal)
    },
    [SETUP_ACTION.install]: step => {
      const installation = reviewed.get(step.agent)
      if (!installation) throw new SetupFailure("stale", "Review the installation again.", "review")
      return installation.install(step.planId, step.signal, step.report)
    },
    [SETUP_ACTION.disconnect]: disconnect,
  }
}

/** Looks for the plugin first, then for a separate skill copy, so nothing is added twice. */
async function probe({ agent, host }: AgentProfile, signal: AbortSignal): Promise<Row> {
  const row = { tool: TOOL.last30days, prerequisites: PREREQUISITES }
  const command = await findAgent(agent, host, signal)
  if (!command) return { ...row, status: ROW_STATUS.missing }

  const copy = await findCopy(agent, command, signal)
  if (!copy) return { ...row, status: ROW_STATUS.missing }
  const { ready, research, scanner } = await checkCopy(copy, agent, command, signal)
  return {
    ...row,
    status: ready ? ROW_STATUS.ready : ROW_STATUS.installed,
    research,
    scanner,
    ...(copy.version !== undefined && { version: copy.version }),
    ...(copy.removable && { disconnect: [
      `Removes the last30days plugin from your ${TOOL_LABEL[agent]} profile`,
      "Keeps your saved research and its settings",
    ] }),
  }
}

async function test({ signal, ...profile }: ToolStep): Promise<Row> {
  const row = await probe(profile, signal)
  if (row.status !== ROW_STATUS.installed) return row
  throw new SetupFailure("unsupported", row.research ?? "Research isn't ready.", "retry")
}

async function disconnect(step: ToolStep): Promise<Row> {
  const command = await requireAgent(step, step.signal)
  await pluginHome(step.agent, command).remove(step.signal)
  return probe(step, step.signal)
}

function prepare(agent: Agent, command: AgentCommand): PreparedInstall {
  const platform = currentPlatform()
  if (!platform) throw unsupported("Unsupported platform")
  return {
    plan: {
      publisher: "Matt Van Horn (mvanhorn on GitHub)",
      source: `${REPOSITORY_URL}/commit/${RELEASE.commit}`,
      version: RELEASE.version,
      os: osName(platform),
      arch: platform.arch,
      prerequisites: [...PREREQUISITES, `${DOWNLOAD_MB} MB download`],
      changes: [
        `Adds the last30days plugin to your ${TOOL_LABEL[agent]} profile in ${agentFolder(agent, command.env)}`,
        ...(agent === AGENT.claudeCode ? ["Runs the plugin's own script after every Claude Code turn to keep finished briefs"] : []),
        "Its first research may download a helper program from the same publisher",
      ],
      digest: RELEASE.commit,
    },
    evidence: [RELEASE.commit],
    execute: async signal => {
      const missing = await missingRuntime(command, signal)
      if (missing.length > 0) {
        throw new SetupFailure("unsupported", `Missing prerequisites: ${missing.join(", ")}. Nothing was installed. Install what is missing, then retry.`, "retry")
      }
      await pluginHome(agent, command).install(signal)
    },
  }
}

interface Copy {
  readonly version: string | undefined
  readonly enabled: boolean
  readonly removable: boolean
  readonly skill: string | undefined
}

async function findCopy(agent: Agent, command: AgentCommand, signal: AbortSignal): Promise<Copy | undefined> {
  const plugin = await pluginHome(agent, command).find(signal)
  if (plugin) return plugin
  for (const folder of skillFolders(agent, command.env)) {
    const copy = join(folder, "skills", TOOL.last30days)
    const version = await skillVersion(copy)
    if (version) return { ...version, enabled: true, removable: false, skill: await findSkill(copy) }
  }
  return undefined
}

function checkCopy({ enabled, skill }: Copy, agent: Agent, command: AgentCommand, signal: AbortSignal) {
  if (!enabled) return broken(`Turned off in ${TOOL_LABEL[agent]}. Turn the plugin on there.`)
  if (skill === undefined) return broken("The installed copy is incomplete. Reinstall it.")
  return checkEngine(skill, command, signal)
}

/** Undefined when the folder holds no skill. */
async function skillVersion(folder: string): Promise<{ version: string | undefined } | undefined> {
  try {
    return { version: /^version: "?([\w.-]+)"?$/m.exec(await readFile(join(folder, "SKILL.md"), "utf8"))?.[1] }
  } catch {
    // Absence is the answer here, not a failure.
    return undefined
  }
}

/** Skills copied by hand or by the publisher's other installer. */
function skillFolders(agent: Agent, env: Environment): string[] {
  const folder = agentFolder(agent, env)
  return agent === AGENT.codex ? [folder, join(homeFolder(env), ".agents")] : [folder]
}

function agentFolder(agent: Agent, env: Environment): string {
  switch (agent) {
    case AGENT.claudeCode: return claudeFolder(env)
    case AGENT.codex: return profileFolder(env)
  }
}
