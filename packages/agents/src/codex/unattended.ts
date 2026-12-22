import type { UnattendedWork } from "../agent-adapter.ts"
import { argumentsOf, text } from "./launch.ts"

/** What Codex says at its end. Its log lines name an error behind a time and go on. */
const ERROR = /^error: *(.+)$/gim

/**
 * Codex may write in the folder of its work and reach the web. On Windows it takes "workspace-write" for "read-only"
 * until its sandbox there is chosen, and then runs no command that does either. This one needs no administrator.
 */
export const unattendedCodex: UnattendedWork = {
  args: [
    "exec", "--skip-git-repo-check", "--ephemeral", "--sandbox", "workspace-write",
    ...argumentsOf({
      "sandbox_workspace_write.network_access": "true",
      ...process.platform === "win32" && { "windows.sandbox": text("unelevated") },
    }),
    "-",
  ],
  failureOf: ({ code, stderr }) => code === 0 ? undefined : [...stderr.matchAll(ERROR)].at(-1)?.[1]?.trim() || "Codex ended without saying why.",
}
