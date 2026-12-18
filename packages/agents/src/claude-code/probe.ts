import { join } from "node:path"

import { AGENT, ROW_STATUS } from "@workbench/contracts"
import { z } from "zod"

import type { AgentState } from "../agent-adapter.ts"
import { findExecutable, homeFolder } from "../executable.ts"
import { SetupFailure } from "../failure.ts"
import type { AgentHost, Environment } from "../host.ts"
import { run } from "../process.ts"

const VERSION = /^(\d+\.\d+\.\d+)/

const accountSchema = z.object({
  loggedIn: z.boolean(),
  email: z.string().nullish(),
  orgName: z.string().nullish(),
})

/** Where Anthropic's installer puts the command. */
export function installFolder(env: Environment): string {
  return join(homeFolder(env), ".local", "bin")
}

export function findClaude(env: Environment): Promise<string | undefined> {
  return findExecutable("claude", env, [installFolder(env)])
}

export async function probeClaude(host: AgentHost, signal: AbortSignal): Promise<AgentState> {
  const env = await host.environment(signal)
  const file = await findClaude(env)
  const row = { tool: AGENT.claudeCode }
  if (!file) return { ...row, status: ROW_STATUS.missing }

  const command = { file, env, cwd: host.neutralFolder }
  const version = VERSION.exec((await run({ ...command, args: ["--version"] }, signal)).stdout)?.[1]
  if (version === undefined) throw unreadable()
  const account = readAccount((await run({ ...command, args: ["auth", "status", "--json"] }, signal)).stdout)
  if (!account.loggedIn) return { ...row, status: ROW_STATUS.installed, version }
  const label = account.email ?? account.orgName
  return { ...row, status: ROW_STATUS.ready, version, ...(label && { accountLabel: label }) }
}

function readAccount(output: string): z.infer<typeof accountSchema> {
  try {
    return accountSchema.parse(JSON.parse(output))
  } catch {
    throw unreadable()
  }
}

function unreadable(): SetupFailure {
  return new SetupFailure("invalid", "Claude Code is installed, but its status couldn't be read.", "retry")
}
