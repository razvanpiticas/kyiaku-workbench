import { join } from "node:path"

import { AGENT, ROW_STATUS } from "@workbench/contracts"
import { z } from "zod"

import type { AgentState } from "../agent-adapter.ts"
import { findExecutable, homeFolder, readVariable, requireVariable } from "../executable.ts"
import { SetupFailure } from "../failure.ts"
import type { AgentHost, Environment } from "../host.ts"
import { run, type Command } from "../process.ts"
import { CodexAppServer } from "./app-server.ts"

const VERSION = /^codex-cli (\d+\.\d+\.\d+\S*)/
/** Leaves the check enough time to end without the label. */
const LABEL_MS = 5000

const accountReply = z.object({
  account: z.object({ email: z.string().nullish() }).nullable(),
})

/** Where OpenAI's installer puts the command. */
export function installFolder(env: Environment): string {
  const chosen = readVariable(env, "CODEX_INSTALL_DIR")
  if (chosen) return chosen
  return process.platform === "win32"
    ? join(requireVariable(env, "LOCALAPPDATA"), "Programs", "OpenAI", "Codex", "bin")
    : join(homeFolder(env), ".local", "bin")
}

export function profileFolder(env: Environment): string {
  return readVariable(env, "CODEX_HOME") || join(homeFolder(env), ".codex")
}

export async function findCodex(host: AgentHost, signal: AbortSignal): Promise<Omit<Command, "args"> | undefined> {
  const env = await host.environment(signal)
  const file = await findExecutable("codex", env, [installFolder(env)])
  return file === undefined ? undefined : { file, env, cwd: host.neutralFolder }
}

export async function probeCodex(host: AgentHost, signal: AbortSignal): Promise<AgentState> {
  const command = await findCodex(host, signal)
  const row = { tool: AGENT.codex }
  if (!command) return { ...row, status: ROW_STATUS.missing }

  const version = VERSION.exec((await run({ ...command, args: ["--version"] }, signal)).stdout)?.[1]
  if (version === undefined) throw new SetupFailure("invalid", "Codex is installed, but its version couldn't be read.", "retry")
  // The text can hold part of an API key, so only the exit code is read.
  const { code } = await run({ ...command, args: ["login", "status"] }, signal)
  if (code !== 0) return { ...row, status: ROW_STATUS.installed, version }
  const label = await readAccountLabel(host, command, signal)
  return { ...row, status: ROW_STATUS.ready, version, ...(label && { accountLabel: label }) }
}

async function readAccountLabel(host: AgentHost, command: Omit<Command, "args">, signal: AbortSignal): Promise<string | undefined> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(LABEL_MS)])
  try {
    return await CodexAppServer.use(command, host.version, limit, async server => {
      const reply = accountReply.parse(await server.request("account/read", { refreshToken: false }, limit))
      return reply.account?.email ?? undefined
    })
  } catch {
    // The login status already proved the sign-in, and app-server is experimental. Without it only the label is unknown.
    signal.throwIfAborted()
    return undefined
  }
}
