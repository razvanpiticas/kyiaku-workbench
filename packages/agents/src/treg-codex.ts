import { SetupFailure, unverified } from "@workbench/programs"
import { z } from "zod"

import { CodexAppServer, untilAborted } from "./codex/app-server.ts"
import type { AgentCommand } from "./host.ts"
import { change, readJson } from "./profile-tool.ts"
import { isTregUrl, sameScopes, TREG_ORIGIN, TREG_SCOPES, TREG_SERVER, TREG_URL, unreachable, type TregLink, type TregSignIn, type TregState } from "./treg-link.ts"

const SETTING = `mcp_servers.${TREG_SERVER}`
const SIGNED_IN = "o_auth"
const SAVED_KEY = "bearer_token"
const SIGNED_OUT = "not_logged_in"
/** Treg refused what Codex sent, or Codex has no key to send. Anything else is a connection that failed. */
const NOT_ACCEPTED = /\bauth(orization|entication)? required\b|\bHTTP 403\b|\bEnvironment variable \S+ .*\bis not set\b/i

const serversSchema = z.array(z.object({
  name: z.string(),
  enabled: z.boolean(),
  auth_status: z.string(),
  transport: z.object({
    url: z.string().nullish(),
    bearer_token_env_var: z.string().nullish(),
    http_headers: z.record(z.string(), z.unknown()).nullish(),
    env_http_headers: z.record(z.string(), z.unknown()).nullish(),
  }),
}))
type Transport = z.infer<typeof serversSchema>[number]["transport"]
const statusReply = z.object({ data: z.array(z.object({ name: z.string(), authStatus: z.string(), toolsError: z.string().nullish() })) })
const configReply = z.object({ config: z.object({ mcp_servers: z.object({ [TREG_SERVER]: z.object({ scopes: z.array(z.string()) }) }) }) })
const loginReply = z.object({ authorizationUrl: z.url() })
const completedNotice = z.object({ name: z.literal(TREG_SERVER), success: z.boolean() })

export class CodexTreg implements TregLink {
  readonly #command: AgentCommand
  readonly #version: string

  constructor(command: AgentCommand, version: string) {
    this.#command = command
    this.#version = version
  }

  async read(signal: AbortSignal): Promise<TregState> {
    const servers = serversSchema.safeParse(await readJson(this.#command, ["mcp", "list", "--json"], signal))
    if (!servers.success) throw new SetupFailure("invalid", "Codex's connections couldn't be read.", "retry")
    const server = servers.data.find(({ name }) => name === TREG_SERVER)
    if (!server) return { entry: "none", status: "signedOut", access: "limited" }
    if (!isTregUrl(server.transport.url)) return { entry: "other", status: "signedOut", access: "limited" }
    const entry = "profile"
    // Codex doesn't say how a server signs in while it is off, so its settings count too.
    const access = server.auth_status === SAVED_KEY || hasKey(server.transport) ? "key" : "limited"
    if (!server.enabled) return { entry, status: "off", access }
    switch (server.auth_status) {
      case SIGNED_OUT: return { entry, status: "signedOut", access }
      case SAVED_KEY:
      case SIGNED_IN: return this.#ask(signal, async server => {
        if (!await accepted(server, signal)) return { entry, status: "signedOut", access }
        return { entry, status: "connected", access: access === "key" || await isLimited(server, signal) ? access : "unknown" }
      })
      default: throw unreachable()
    }
  }

  connect({ signal, openExternal }: TregSignIn): Promise<void> {
    return this.#ask(signal, async server => {
      // Codex can still hold a permission from an earlier connection, and nobody knows what that one allows.
      // The server stays off until the new permission has replaced it.
      await write(server, { url: TREG_URL, enabled: false }, signal)

      const completed = server.notice("mcpServer/oauthLogin/completed")
      // It also rejects when the server stops after a cancelled sign-in that no longer waits for it.
      completed.catch(() => undefined)
      const reply = loginReply.parse(await server.request("mcpServer/oauth/login", { name: TREG_SERVER, scopes: TREG_SCOPES }, signal))
      requireLimited(new URL(reply.authorizationUrl))
      await openExternal(reply.authorizationUrl)
      if (!completedNotice.parse(await untilAborted(completed, signal)).success) {
        throw new SetupFailure("denied", "Treg didn't complete the connection.", "retry")
      }
      // The entry names its permissions only once they are true.
      await write(server, { enabled: true, scopes: TREG_SCOPES }, signal)
    })
  }

  /** Removing an entry keeps its permission, so that goes first. An entry from before stays, turned off. */
  async undo({ entry, status }: TregState, signal: AbortSignal): Promise<void> {
    try {
      // The permission of a server that was off is the member's own, unless this connection replaced it.
      if (status !== "off") await this.signOut(signal)
    } finally {
      if (entry === "none") await this.forget(signal)
      else await this.#ask(signal, server => write(server, { enabled: false }, signal))
    }
  }

  async signOut(signal: AbortSignal): Promise<void> {
    // Elsewhere the system's password store holds one permission for every Codex profile with this server.
    if (process.platform !== "win32") return
    await change(this.#command, ["mcp", "logout", TREG_SERVER], "Codex couldn't sign out of Treg.", signal)
  }

  async forget(signal: AbortSignal): Promise<void> {
    await change(this.#command, ["mcp", "remove", TREG_SERVER], "Codex couldn't remove Treg.", signal)
  }

  async #ask<T>(signal: AbortSignal, work: (server: CodexAppServer) => Promise<T>): Promise<T> {
    try {
      return await CodexAppServer.use(this.#command, this.#version, signal, work)
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SetupFailure) throw error
      throw new SetupFailure("uncertain", "Codex didn't answer. Update Codex, then retry.", "retry")
    }
  }
}

/** Whether Treg still takes what Codex saved. Codex lists Treg's tools for this. No other server starts, and no tool runs. */
async function accepted(server: CodexAppServer, signal: AbortSignal): Promise<boolean> {
  const reply = statusReply.parse(await server.request("mcpServerStatus/list", { serverName: TREG_SERVER, detail: "toolsAndAuthOnly" }, signal))
  const status = reply.data.find(({ name }) => name === TREG_SERVER)
  if (!status || status.authStatus === "notLoggedIn" || NOT_ACCEPTED.test(status.toolsError ?? "")) return false
  if (status.toolsError) throw unreachable()
  return true
}

/** An entry that doesn't name exactly these two permissions is shown as one that may spend. */
async function isLimited(server: CodexAppServer, signal: AbortSignal): Promise<boolean> {
  const reply = configReply.safeParse(await server.request("config/read", { includeLayers: false }, signal))
  return reply.success && sameScopes(reply.data.config.mcp_servers[TREG_SERVER].scopes, TREG_SCOPES)
}

async function write(server: CodexAppServer, value: object, signal: AbortSignal): Promise<void> {
  await server.request("config/value/write", { keyPath: SETTING, value, mergeStrategy: "upsert" }, signal)
}

function hasKey({ bearer_token_env_var, http_headers, env_http_headers }: Transport): boolean {
  return Boolean(bearer_token_env_var) || Object.keys({ ...http_headers, ...env_http_headers }).some(name => /^authorization$/i.test(name))
}

/** Codex asks for everything Treg has when it isn't told otherwise, so the page opens only with the two free permissions. */
function requireLimited(page: URL): void {
  const asked = page.searchParams.get("scope")?.split(" ") ?? []
  if (page.origin === TREG_ORIGIN && sameScopes(asked, TREG_SCOPES)) return
  throw unverified("Codex asked Treg for other permissions than shown here. Nothing was opened.")
}
