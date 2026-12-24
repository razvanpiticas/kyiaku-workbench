import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { readVariable, run } from "@workbench/programs"
import { z } from "zod"

import { homeFolder } from "./executable.ts"
import type { AgentCommand } from "./host.ts"
import { change } from "./profile-tool.ts"
import { isTregUrl, sameScopes, TREG_SCOPES, TREG_SERVER, TREG_URL, unreachable, type TregLink, type TregSignIn, type TregState } from "./treg-link.ts"

const settingsSchema = z.object({
  mcpServers: z.object({ [TREG_SERVER]: z.object({ oauth: z.object({ scopes: z.string() }) }) }),
})

/** Claude Code says this instead of asking for a sign-in when the entry brings its own key. */
const KEY_REFUSED = /^Server rejected the (configured )?Authorization header\b/

const NOT_USED: TregState = { entry: "none", status: "signedOut", access: "limited" }

export class ClaudeTreg implements TregLink {
  readonly #command: AgentCommand

  constructor(command: AgentCommand) {
    this.#command = command
  }

  /** Claude Code reaches the server to answer this. A missing server ends with code 1, and there is no JSON. */
  async read(signal: AbortSignal): Promise<TregState> {
    const { code, stdout } = await run({ ...this.#command, args: ["mcp", "get", TREG_SERVER] }, signal)
    if (code !== 0) return NOT_USED
    const line = (name: string) => new RegExp(`^\\s*${name}: *(.+?)\\s*$`, "m").exec(stdout)?.[1]
    if (!isTregUrl(line("URL"))) return { entry: "other", status: "signedOut", access: "limited" }

    const answer = line("Status") ?? ""
    // Claude Code skips a project's server the member didn't approve. One in the profile works beside it.
    if (/\b(Pending approval|Rejected)\b/.test(answer)) return NOT_USED
    const entry = line("Scope")?.startsWith("User config") ? "profile" : "elsewhere"
    if (KEY_REFUSED.test(line("Issue") ?? "")) return { entry, status: "signedOut", access: "key" }
    const status = /\bConnected\b/.test(answer) ? "connected" : "signedOut"
    if (status === "signedOut" && !/\bNeeds authentication\b/.test(answer)) throw unreachable()
    if (line("Authorization") !== undefined) return { entry, status, access: "key" }
    const limited = status === "signedOut" || (entry === "profile" && await this.#isLimited())
    return { entry, status, access: limited ? "limited" : "unknown" }
  }

  async connect({ entry, signal, runInTerminal }: TregSignIn): Promise<void> {
    // An entry from before may ask for every permission, and only a new one can name them.
    if (entry === "profile") await this.forget(signal)
    const server = { type: "http", url: TREG_URL, oauth: { scopes: TREG_SCOPES.join(" ") } }
    await change(
      this.#command, ["mcp", "add-json", TREG_SERVER, "-", "-s", "user"],
      "Claude Code couldn't add Treg. Update Claude Code, then retry.", signal, JSON.stringify(server),
    )
    await runInTerminal({ ...this.#command, args: ["mcp", "login", TREG_SERVER] })
  }

  /** Removing an entry also deletes its permission. */
  undo({ entry }: TregState, signal: AbortSignal): Promise<void> {
    return entry === "none" ? this.forget(signal) : this.signOut(signal)
  }

  async signOut(signal: AbortSignal): Promise<void> {
    await change(this.#command, ["mcp", "logout", TREG_SERVER], "Claude Code couldn't sign out of Treg.", signal)
  }

  async forget(signal: AbortSignal): Promise<void> {
    await change(this.#command, ["mcp", "remove", TREG_SERVER, "-s", "user"], "Claude Code couldn't remove Treg.", signal)
  }

  /** Claude Code prints no scopes, so this reads the profile's entry itself. Nothing else is taken from the file. */
  async #isLimited(): Promise<boolean> {
    const { env } = this.#command
    const file = join(readVariable(env, "CLAUDE_CONFIG_DIR") || homeFolder(env), ".claude.json")
    try {
      const settings = settingsSchema.safeParse(JSON.parse(await readFile(file, "utf8")))
      return settings.success && sameScopes(settings.data.mcpServers[TREG_SERVER].oauth.scopes.split(" "), TREG_SCOPES)
    } catch {
      // An entry that can't be read is shown as one that may spend.
      return false
    }
  }
}
