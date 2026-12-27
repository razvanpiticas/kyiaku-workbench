import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import type { Computer } from "../fixtures/computer.ts"
import type { Model } from "../fixtures/model.ts"

/** Copies of the real programs. Never name an installed one: Claude Code updates the program it was started from. */
export const REAL = { claude: process.env["WORKBENCH_REAL_CLAUDE"], codex: process.env["WORKBENCH_REAL_CODEX"] }

/**
 * Gives both agents a profile of the test's own that is past every first question, trusts these folders and asks the
 * scripted model. Answers the variables that they need for it. `claude` adds to the settings of Claude Code.
 */
export async function settle(computer: Computer, model: Model, folders: readonly string[], claude: object = {}): Promise<Record<string, string>> {
  const profile = join(computer.home, ".claude")
  await writeFile(join(profile, ".claude.json"), JSON.stringify({
    hasCompletedOnboarding: true, theme: "dark", projects: Object.fromEntries(folders.map(folder => [folder.replaceAll("\\", "/"), { hasTrustDialogAccepted: true }])),
  }))
  await writeFile(join(profile, "settings.json"), JSON.stringify({ permissions: { defaultMode: "default" }, tui: "fullscreen", ...claude }))
  await writeFile(join(computer.home, ".codex", "config.toml"), [
    "model = \"gpt-5.4\"", "model_provider = \"scripted\"", "approval_policy = \"on-request\"", "sandbox_mode = \"danger-full-access\"", "check_for_update_on_startup = false",
    "[model_providers.scripted]", "name = \"scripted\"", `base_url = "${model.address}/v1"`, "wire_api = \"responses\"", "env_key = \"SCRIPTED_KEY\"",
    // Codex compares the folders of Windows in small letters.
    ...folders.flatMap(folder => [`[projects.'${process.platform === "win32" ? folder.toLowerCase() : folder}']`, "trust_level = \"trusted\""]),
  ].join("\n"))
  await writeFile(join(computer.home, ".codex", "auth.json"), JSON.stringify({ OPENAI_API_KEY: "untried" }))
  return {
    ANTHROPIC_BASE_URL: model.address, ANTHROPIC_AUTH_TOKEN: "untried", DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ENABLE_TOOL_SEARCH: "false",
    SCRIPTED_KEY: "untried", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1",
  }
}
