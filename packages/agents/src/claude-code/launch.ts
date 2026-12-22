import { readFile, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { SESSION_FILE_VARIABLE } from "@workbench/contracts"
import { z } from "zod"

import type { Connection, LaunchRequest } from "../agent-adapter.ts"
import { homeFolder, readVariable } from "../executable.ts"
import { SetupFailure } from "../failure.ts"
import type { Environment, ProductServer } from "../host.ts"
import type { AgentCommand } from "../process.ts"
import { freeName, productAt, productBehind, type LocalServer, type ProductConnection } from "../product-bridge.ts"
import { readJson } from "../profile-tool.ts"
import { UPDATES_OFF } from "./update.ts"

/** Claude Code names each of its tool servers by one of these. */
type DeniedServer = { readonly serverUrl: string } | { readonly serverCommand: readonly string[] } | { readonly serverName: string }

const PLUGIN_LIST = ["plugin", "list", "--json"]
const SETTINGS_OPTION = "--settings"
/** A project shares its tool servers in this file. Claude Code reads it in every folder above the session's too. */
const PROJECT_FILE = ".mcp.json"

const serverSchema = z.union([
  z.object({ url: z.string() }),
  z.object({ command: z.string(), args: z.array(z.string()).default([]), env: z.record(z.string(), z.string()).default({}) }),
])
type Server = z.infer<typeof serverSchema>
const serversSchema = z.record(z.string(), z.unknown()).default({})
const profileSchema = z.object({
  mcpServers: serversSchema,
  projects: z.record(z.string(), z.object({ mcpServers: serversSchema })).default({}),
})
const projectSchema = z.object({ mcpServers: serversSchema })
const pluginsSchema = z.array(z.object({ id: z.string(), enabled: z.boolean().default(true), mcpServers: serversSchema }))

/** What the member's profile and plugins already know of the products. */
interface KnownServers {
  readonly own: readonly ProductConnection<Server>[]
  readonly plugins: readonly ProductConnection<Server>[]
  /** Servers that only another folder's sessions use. */
  readonly elsewhere: readonly ProductConnection<Server>[]
  /** Names of servers that have nothing to do with a product. */
  readonly taken: ReadonlySet<string>
}

/** Its commands that neither start nor continue a conversation in this terminal. */
const OTHER_COMMANDS = new Set([
  "accept-program", "agents", "attach", "auth", "auto-mode", "doctor", "gateway", "import", "install", "logs", "mcp", "plugin", "plugins", "purge",
  "respawn", "rm", "setup-token", "stop", "kill", "ultrareview", "update", "upgrade",
])
/** Options that only print something, or whose conversation goes on without this terminal. */
const OTHER_OPTIONS = new Set(["-h", "--help", "-v", "--version", "--bg", "--background", "--cloud"])

export function startsClaudeSession(args: readonly string[]): boolean {
  return !OTHER_COMMANDS.has(args[0] ?? "") && !args.some(arg => OTHER_OPTIONS.has(arg))
}

/**
 * Both files belong to this session only, and stay as long as it does: Claude Code starts itself again with the same
 * arguments, for example after /tui. It hands its whole environment to every tool server and shell command, so each link
 * reads its secret from a file of its own. Everything in the member's profile counts as it is, such as the status line.
 */
export async function connectClaude({ host, command, typed, link, without, signal }: LaunchRequest): Promise<Connection> {
  const denied = [...host.productServers, ...without]
  const known = await knownServers(command, denied, signal)
  const names = namesFor(host.productServers, known)
  const member = await settingsIn(typed, command.cwd)
  const [servers, settings] = [join(link.folder, "servers.json"), join(link.folder, "settings.json")]
  const mcpServers = await Promise.all(link.doors.map(async ({ server, args, secretFile }) =>
    [names.get(server) ?? server, { type: "stdio", command: link.file, args, env: { [SESSION_FILE_VARIABLE]: await secretFile() } }] as const))
  await writePrivate(servers, { mcpServers: Object.fromEntries(mcpServers) })
  const deniedMcpServers: DeniedServer[] = [
    ...denied.map(({ origin }) => ({ serverUrl: `${origin}/*` })),
    ...[...known.own, ...known.elsewhere].flatMap(({ server }) => "command" in server ? [{ serverCommand: [server.command, ...server.args] }] : []),
    // A plugin's arguments hold a folder that only Claude Code fills in, so its servers go by name.
    ...known.plugins.flatMap(({ name, server }) => "command" in server ? [{ serverName: name }] : []),
  ]
  // Claude Code merges this list with the member's own. The addresses cover plugins and connectors too.
  await writePrivate(settings, {
    ...member?.settings,
    deniedMcpServers: [...member?.settings.deniedMcpServers ?? [], ...deniedMcpServers],
    env: { ...member?.settings.env, ...UPDATES_OFF },
  })
  // The last one takes a single value, because the one before it would take the member's message for another file.
  return { args: ["--mcp-config", servers, "--settings", settings], ...(member && { typed: member.others }) }
}

const typedSettingsSchema = z.looseObject({ deniedMcpServers: z.array(z.unknown()).optional(), env: z.record(z.string(), z.unknown()).optional() })

/** Claude Code takes only one --settings, so the one that the member typed joins the session's own. It is a file or the text itself. */
async function settingsIn(typed: readonly string[], folder: string): Promise<{ settings: z.infer<typeof typedSettingsSchema>, others: string[] } | undefined> {
  const at = typed.findLastIndex(arg => arg === SETTINGS_OPTION || arg.startsWith(`${SETTINGS_OPTION}=`))
  if (at === -1) return undefined
  const inline = typed[at]?.startsWith(`${SETTINGS_OPTION}=`) === true
  const value = inline ? typed[at]?.slice(SETTINGS_OPTION.length + 1) : typed[at + 1]
  try {
    const text = value?.trimStart().startsWith("{") ? value : await readFile(resolve(folder, value ?? ""), "utf8")
    return { settings: typedSettingsSchema.parse(JSON.parse(text.replace(/^\uFEFF/, ""))), others: typed.toSpliced(at, inline ? 1 : 2) }
  } catch {
    throw new SetupFailure("invalid", "Workbench couldn't read the settings that you named with --settings.", "retry")
  }
}

/**
 * Each product's server takes the place of the connection that the session turns off, under the same name. The tools are
 * then called as they are outside Workbench, so the member's permission rules, hooks and the products' skills fit them.
 */
function namesFor(products: readonly ProductServer[], { own, plugins, taken }: KnownServers): ReadonlyMap<string, string> {
  return new Map(products.map(({ id }) => {
    const connection = [...plugins, ...own].find(({ product }) => product === id)
    return [id, connection ? toolPrefix(connection.name) : freeName(id, taken)]
  }))
}

/** How Claude Code writes the name of a server in front of its tools. */
function toolPrefix(name: string): string {
  return name.replace(/[^\w-]/g, "_")
}

async function knownServers(command: AgentCommand, products: readonly ProductServer[], signal: AbortSignal): Promise<KnownServers> {
  const profile = profileSchema.safeParse(await readProfile(command.env))
  const plugins = pluginsSchema.safeParse(await readJson(command, PLUGIN_LIST, signal))
  const projects = projectSchema.array().safeParse(await Promise.all(foldersAbove(command.cwd).map(folder => readServers(join(folder, PROJECT_FILE)))))
  if (!profile.success || !plugins.success || !projects.success) throw unreadable()
  const shared = projects.data.map(({ mcpServers }) => mcpServers)
  const own = [profile.data.mcpServers, ...shared].flatMap(servers => connectionsIn(servers, products))
  return {
    own,
    plugins: plugins.data.filter(({ enabled }) => enabled).flatMap(({ id, mcpServers }) =>
      connectionsIn(mcpServers, products).map(connection => ({ ...connection, name: `plugin:${id.split("@")[0]}:${connection.name}` }))),
    elsewhere: Object.values(profile.data.projects).flatMap(({ mcpServers }) => connectionsIn(mcpServers, products)),
    taken: new Set([profile.data.mcpServers, ...shared].flatMap(servers => Object.keys(servers)).filter(name => !own.some(connection => connection.name === name)).map(toolPrefix)),
  }
}

function connectionsIn(servers: Readonly<Record<string, unknown>>, products: readonly ProductServer[]): ProductConnection<Server>[] {
  return Object.entries(servers).flatMap(([name, entry]) => {
    const server = serverSchema.safeParse(entry)
    const product = server.success ? productOf(server.data, products) : undefined
    return server.success && product !== undefined ? [{ product, name, server: server.data }] : []
  })
}

function productOf(server: Server, products: readonly ProductServer[]): string | undefined {
  return "url" in server ? productAt(server.url, products) : productBehind(server satisfies LocalServer, products)
}

/** The file that holds the servers a member added. No command of Claude Code lists them with their variables. */
function readProfile(env: Environment): Promise<unknown> {
  return readServers(join(readVariable(env, "CLAUDE_CONFIG_DIR") || homeFolder(env), ".claude.json"))
}

function foldersAbove(folder: string): string[] {
  const parent = dirname(folder)
  return parent === folder ? [folder] : [folder, ...foldersAbove(parent)]
}

async function readServers(file: string): Promise<unknown> {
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
