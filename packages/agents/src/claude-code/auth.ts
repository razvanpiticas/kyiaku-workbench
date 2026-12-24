import { SetupFailure } from "@workbench/programs"

import type { SignInOption, SignInRequest } from "../agent-adapter.ts"
import { claudeCommand } from "./probe.ts"

/** The choices `claude auth login` has. */
export const CLAUDE_SIGN_IN: readonly SignInOption[] = [
  { id: "claudeai", label: "Claude subscription", argument: "--claudeai" },
  { id: "console", label: "Anthropic Console, billed by API usage", argument: "--console" },
  { id: "sso", label: "Single sign-on", argument: "--sso" },
]

/** Claude Code runs its own sign-in in a terminal, because it may ask for a code. Workbench reads neither the code nor the page. */
export async function signInToClaude({ host, signal, method, runInTerminal }: SignInRequest): Promise<void> {
  const command = await claudeCommand(host, signal)
  if (!command) throw new SetupFailure("unsupported", "Install Claude Code before signing in.", "retry")
  const option = CLAUDE_SIGN_IN.find(({ id }) => id === method)
  if (!option) throw new Error(`Claude Code has no sign-in called ${method}`)
  // The check afterwards decides whether it worked. The exit code isn't documented.
  await runInTerminal({ ...command, args: ["auth", "login", option.argument] })
}
