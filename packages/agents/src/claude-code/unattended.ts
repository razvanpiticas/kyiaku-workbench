import { z } from "zod"

import type { UnattendedWork } from "../agent-adapter.ts"

/** Claude Code prints one JSON object at its end. `is_error` stands beside a "success" that only means it ended in order. */
const endSchema = z.object({ is_error: z.boolean(), result: z.string().optional() })

/** In its automatic mode Claude Code decides about each call itself, and what it would still ask is denied at once. */
export const unattendedClaude: UnattendedWork = {
  // Earlier ones still ask for permissions.
  least: "2.1.259",
  args: ["-p", "--permission-mode", "auto", "--permission-prompts", "none", "--output-format", "json", "--no-session-persistence"],
  failureOf: ({ code, stdout }) => {
    const end = read(stdout)
    if (code === 0 && end?.is_error === false) return undefined
    return end?.result?.trim() || "Claude Code ended without saying why."
  },
}

function read(output: string): z.infer<typeof endSchema> | undefined {
  try {
    return endSchema.safeParse(JSON.parse(output)).data
  } catch {
    return undefined
  }
}
