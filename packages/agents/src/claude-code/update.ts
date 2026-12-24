import { run, runApart } from "@workbench/programs"

import type { AgentHost } from "../host.ts"
import { claudeCommand } from "./probe.ts"

/**
 * For a session. Claude Code takes its own program away for a moment while it updates itself in the background, so closing
 * the terminal just then would leave the member without the command.
 */
export const UPDATES_OFF = { DISABLE_AUTOUPDATER: "1" } as const

/** Claude Code's own word on the matter, whichever variable, setting or package manager decides. */
const UPDATES_ITSELF = /^Auto-updates: enabled\b/m

/**
 * Does in a program of its own what a session may not: nothing that Workbench closes can end this one halfway. A member
 * who turned updates off gets none. The signal ends the question, but never an update that began.
 */
export async function updateClaude(host: AgentHost, signal: AbortSignal, began: () => void): Promise<void> {
  const command = await claudeCommand(host, signal)
  if (!command) return
  const { stdout } = await run({ ...command, args: ["doctor"] }, signal)
  if (!UPDATES_ITSELF.test(stdout)) return
  began()
  await runApart({ ...command, args: ["update"] })
}
