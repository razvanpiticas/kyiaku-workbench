import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { SESSION_FILE_VARIABLE, SESSION_SERVER } from "@workbench/contracts"
import { z } from "zod"

import type { LaunchRequest } from "../agent-adapter.ts"
import { homeFolder, readVariable } from "../executable.ts"
import { SetupFailure } from "../failure.ts"
import type { Environment } from "../host.ts"
import type { AgentCommand, Command } from "../process.ts"
import { reachesServer, type LocalServer } from "../product-bridge.ts"
import { readJson } from "../profile-tool.ts"
import { UPDATES_OFF } from "./update.ts"

/** Claude Code names each of its tool servers by one of these. */
type DeniedServer = { readonly serverUrl: string } | { readonly serverCommand: readonly string[] } | { readonly serverName: string }

const PLUGIN_LIST = ["plugin", "list", "--json"]

/** Servers with an address are left to the list of addresses, so only programs matter here. */
const programSchema = z.object({
  command: z.string(), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).default({}),
})
const serversSchema = z.record(z.string(), z.unknown()).default({})
const profileSchema = z.object({
  mcpServers: serversSchema,
  projects: z.record(z.string(), z.object({ mcpServers: serversSchema })).default({}),
})
const pluginsSchema = z.array(z.object({ id: z.string(), mcpServers: serversSchema }))

/**
 * Both files belong to this session only, and stay as long as it does: Claude Code starts itself again with the same
 * arguments, for example after /tui. It hands its whole environment to every tool server and shell command, so the link
 * reads the session's secret from a file of its own.
 */
export async function launchClaude({ host, command, link, signal }: LaunchRequest): Promise<Command> {
  const deniedMcpServers: DeniedServer[] = [
    ...host.productServers.map(origin => ({ serverUrl: `${origin}/*` })),
    ...await productBridges(command, host.productServers, signal),
  ]
  const servers = join(link.folder, "servers.json")
  const settings = join(link.folder, "settings.json")
  await writePrivate(servers, {
    mcpServers: {
      [SESSION_SERVER]: { type: "stdio", command: link.file, args: link.args, env: { [SESSION_FILE_VARIABLE]: await link.secretFile() } },
    },
  })
  // Claude Code merges this list with the member's own. The addresses cover plugins and connectors too.
  await writePrivate(settings, { deniedMcpServers, env: UPDATES_OFF })
  return { ...command, args: ["--mcp-config", servers, "--settings", settings] }
}

/** Programs in the member's profile and plugins that reach a product. Claude Code compares a program exactly, with every argument. */
async function productBridges(command: AgentCommand, origins: readonly string[], signal: AbortSignal): Promise<DeniedServer[]> {
  const profile = profileSchema.safeParse(await readProfile(command.env))
  const plugins = pluginsSchema.safeParse(await readJson(command, PLUGIN_LIST, signal))
  if (!profile.success || !plugins.success) throw unreadable()
  const own = [profile.data, ...Object.values(profile.data.projects)].flatMap(({ mcpServers }) => bridgesIn(mcpServers, origins))
  return [
    ...own.map(([, server]) => ({ serverCommand: [server.command, ...server.args] })),
    // A plugin's arguments hold a folder that only Claude Code fills in, so its servers go by name.
    ...plugins.data.flatMap(({ id, mcpServers }) =>
      bridgesIn(mcpServers, origins).map(([name]) => ({ serverName: `plugin:${id.split("@")[0]}:${name}` }))),
  ]
}

function bridgesIn(servers: Readonly<Record<string, unknown>>, origins: readonly string[]): [string, LocalServer][] {
  return Object.entries(servers).flatMap(([name, server]): [string, LocalServer][] => {
    const program = programSchema.safeParse(server)
    return program.success && reachesServer(program.data, origins) ? [[name, program.data]] : []
  })
}

/** The file that holds the servers a member added. No command of Claude Code lists them with their variables. */
async function readProfile(env: Environment): Promise<unknown> {
  const file = join(readVariable(env, "CLAUDE_CONFIG_DIR") || homeFolder(env), ".claude.json")
  try {
    return JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""))
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {}
    throw unreadable()
  }
}

function unreadable(): SetupFailure {
  return new SetupFailure("invalid", "Workbench couldn't read the tool servers of your Claude Code profile, so it can't keep them apart from this session.", "retry")
}

function writePrivate(file: string, content: object): Promise<void> {
  return writeFile(file, JSON.stringify(content), { mode: 0o600, flag: "wx" })
}
