import { access } from "node:fs/promises"
import { join } from "node:path"

import { AGENT, ROW_STATUS, TOOL, type Agent, type Row } from "@workbench/contracts"
import { z } from "zod"

import { profileFolder } from "./codex/probe.ts"
import { homeFolder, readVariable } from "./executable.ts"
import { SetupFailure } from "./failure.ts"
import { findAgent } from "./find-agent.ts"
import type { AgentHost, Environment } from "./host.ts"
import type { AgentCommand } from "./process.ts"
import { readJson } from "./profile-tool.ts"

const PREREQUISITES = ["Python 3.12 or later"]
const PLUGIN = "last30days@last30days-skill"
const SKILL = join("skills", "last30days", "SKILL.md")

const claudePlugins = z.array(z.object({ id: z.string(), version: z.string() }))
const codexPlugins = z.object({ installed: z.array(z.object({ pluginId: z.string(), version: z.string().nullish() })) })

/** Looks for the plugin first, then for a separate skill copy, so nothing is added twice. */
export async function probeLast30days(agent: Agent, host: AgentHost, signal: AbortSignal): Promise<Row> {
  const row = { tool: TOOL.last30days, prerequisites: PREREQUISITES }
  const command = await findAgent(agent, host, signal)
  if (!command) return { ...row, status: ROW_STATUS.missing }

  const plugin = await findPlugin(agent, command, signal)
  if (plugin) return { ...row, status: ROW_STATUS.installed, ...(plugin.version && { version: plugin.version }) }
  for (const folder of skillFolders(agent, command.env)) {
    if (await exists(join(folder, SKILL))) return { ...row, status: ROW_STATUS.installed }
  }
  return { ...row, status: ROW_STATUS.missing }
}

async function findPlugin(agent: Agent, command: AgentCommand, signal: AbortSignal): Promise<{ version: string | undefined } | undefined> {
  const listed = await readJson(command, ["plugin", "list", "--json"], signal)
  const plugins = agent === AGENT.claudeCode
    ? claudePlugins.safeParse(listed).data
    : codexPlugins.safeParse(listed).data?.installed.map(({ pluginId, version }) => ({ id: pluginId, version }))
  if (!plugins) throw new SetupFailure("invalid", "The agent's plugin list couldn't be read.", "retry")
  const found = plugins.find(({ id }) => id === PLUGIN)
  return found && { version: found.version ?? undefined }
}

function skillFolders(agent: Agent, env: Environment): string[] {
  switch (agent) {
    case AGENT.claudeCode:
      return [readVariable(env, "CLAUDE_CONFIG_DIR") || join(homeFolder(env), ".claude")]
    case AGENT.codex:
      return [profileFolder(env), join(homeFolder(env), ".agents")]
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    // Absence is the answer here, not a failure.
    return false
  }
}
