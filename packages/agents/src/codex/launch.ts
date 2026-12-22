import { QUESTION_WAIT_MS, SESSION_SERVER, type SessionDoor } from "@workbench/contracts"
import { z } from "zod"

import type { Connection, LaunchRequest } from "../agent-adapter.ts"
import { SetupFailure } from "../failure.ts"
import type { ProductServer } from "../host.ts"
import { run, type AgentCommand, type Command } from "../process.ts"
import { freeName, productAt, productBehind, type ProductConnection } from "../product-bridge.ts"

/** Codex lists a server with any other name too, but never starts it. */
const STARTABLE = /^[\w:@/.-]+$/
/** Codex splits the name of a setting at every dot, and needs quotes around other signs. */
const PLAIN = /^[\w-]+$/
const LIST = ["mcp", "list", "--json"]
/** Codex ends a tool call after a minute by default, and Workbench's own server waits for the member's answer to a question. */
const QUESTION_LIMIT_S = Math.ceil(QUESTION_WAIT_MS / 1000) + 60

const serversSchema = z.array(z.object({
  name: z.string(),
  transport: z.union([
    z.object({ url: z.string() }),
    z.object({ command: z.string(), args: z.array(z.string()), env: z.record(z.string(), z.string()).nullish() }),
  ]),
}))
type Server = z.infer<typeof serversSchema>[number]
type Transport = Server["transport"]

/** Settings of one session, by name. */
type Settings = Readonly<Record<string, string>>

/** Its commands that neither start nor continue a conversation on this computer. */
const OTHER_COMMANDS = new Set([
  "agents", "login", "logout", "mcp", "plugin", "app-server", "remote-control", "app", "completion", "update", "doctor", "sandbox", "debug", "queue",
  "archive", "delete", "migrate-rollouts", "migrate-nfs-db", "unarchive", "exec-server", "features", "help",
])
/** Options that only print something, or that work on another computer. */
const OTHER_OPTIONS = new Set(["-h", "--help", "-V", "--version", "--cloud", "--remote"])

export function startsCodexSession(args: readonly string[]): boolean {
  return !OTHER_COMMANDS.has(args[0] ?? "") && !args.some(arg => OTHER_OPTIONS.has(arg))
}

/**
 * Settings on the command line count for this session only and leave Codex's own file alone. Codex gives a tool server
 * just the variables it is told to, by name, so no secret stands in an argument. Its shell commands get every variable,
 * so these are emptied for them.
 *
 * Without anybody there Codex refuses every tool that its server marks as destructive, because it would ask first. The
 * products' own tools are what the work is for, so they need no approval then.
 */
export async function connectCodex({ host, command, link, without, attended, signal }: LaunchRequest): Promise<Connection> {
  const listed = await listServers({ ...command, args: LIST }, signal)
  const connections = connectionsIn(listed, [...host.productServers, ...without])
  const names = await namesFor(host.productServers, { listed, connections, signal, command, file: link.file })
  const servers = link.doors.map(door => {
    const name = names.get(door.server) ?? door.server
    return {
      ...settingsFor(name, link.file, door),
      ...door.server === SESSION_SERVER && { [`mcp_servers.${SESSION_SERVER}.tool_timeout_sec`]: String(QUESTION_LIMIT_S) },
      ...!attended && { [`mcp_servers.${name}.default_tools_approval_mode`]: text("approve") },
    }
  })
  const settings: Settings = {
    ...turnedOff(connections.filter(({ name }) => ![...names.values()].includes(name))),
    ...Object.assign({}, ...servers),
    ...Object.fromEntries(link.doors.map(({ variable }) => [`shell_environment_policy.set.${variable.name}`, text("")])),
  }
  return {
    env: Object.fromEntries(link.doors.map(({ variable: { name, value } }) => [name, value])),
    // Without the first one Codex leaves a server running after the session and hands it to the next one.
    args: ["--no-daemon", ...argumentsOf(settings)],
  }
}

/** A plugin's server has no settings of its own here, so its address or program has to come along. */
function turnedOff(connections: readonly ProductConnection<Transport>[]): Settings {
  const off = connections.map(({ name, server }) =>
    `'${name}'={${"url" in server ? `url=${text(server.url)}` : `command=${text(server.command)}`},enabled=false}`)
  // The names may hold dots, so they stand in a value. It replaces what came before it.
  return off.length > 0 ? { mcp_servers: `{${off.join()}}` } : {}
}

function settingsFor(name: string, file: string, { args, variable }: Pick<SessionDoor, "args" | "variable">): Settings {
  return {
    [`mcp_servers.${name}.command`]: text(file),
    [`mcp_servers.${name}.args`]: `[${args.map(text).join()}]`,
    [`mcp_servers.${name}.env_vars`]: `[${text(variable.name)}]`,
    [`mcp_servers.${name}.enabled`]: "true",
  }
}

interface Naming {
  readonly listed: readonly Server[]
  readonly connections: readonly ProductConnection<Transport>[]
  readonly signal: AbortSignal
  readonly command: AgentCommand
  readonly file: string
}

/**
 * Each product's server takes the place of the connection that the session turns off, under the same name, so that the
 * tools are called as they are outside Workbench. Codex mixes a setting here with the one in its file and refuses a
 * program in place of an address there. Only a try tells, and then the server gets a name of its own.
 */
async function namesFor(products: readonly ProductServer[], { listed, connections, signal, command, file }: Naming): Promise<ReadonlyMap<string, string>> {
  const taken = new Set(listed.map(({ name }) => name))
  const wanted = new Map(products.flatMap(({ id }) => {
    const name = connections.find(connection => connection.product === id && PLAIN.test(connection.name))?.name
    return name === undefined ? [] : [[id, name] as const]
  }))
  const works = async (names: Iterable<string>) => {
    const settings = Object.assign({}, ...[...names].map(name => settingsFor(name, file, { args: [], variable: { name: "NONE", value: "" } }))) as Settings
    return (await run({ ...command, args: [...argumentsOf(settings), ...LIST] }, signal)).code === 0
  }
  const usable = wanted.size > 0 && await works(wanted.values())
  return new Map(products.map(({ id }) => [id, (usable ? wanted.get(id) : undefined) ?? freeName(id, taken)]))
}

export function argumentsOf(settings: Settings): string[] {
  return Object.entries(settings).flatMap(([name, value]) => ["-c", `${name}=${value}`])
}

async function listServers(listing: Command, signal: AbortSignal): Promise<readonly Server[]> {
  const { code, stdout } = await run(listing, signal)
  const servers = code === 0 ? serversSchema.safeParse(parse(stdout)) : undefined
  if (servers?.success) return servers.data
  throw new SetupFailure("invalid", "Workbench couldn't read the tool servers of your Codex profile, so it can't keep them apart from this session.", "retry")
}

/** The connections to a product that the member's profile and its plugins already have. */
function connectionsIn(servers: readonly Server[], products: readonly ProductServer[]): ProductConnection<Transport>[] {
  return servers.flatMap(({ name, transport }) => {
    const product = "url" in transport ? productAt(transport.url, products) : productBehind({ ...transport, env: transport.env ?? {} }, products)
    return product !== undefined && STARTABLE.test(name) ? [{ product, name, server: transport }] : []
  })
}

/** A text value in Codex's own notation that needs no double quote and no backslash, which shells would read themselves. */
export function text(value: string): string {
  const plain = process.platform === "win32" ? value.replaceAll("\\", "/") : value
  if (/'''|'$|[\r\n]/.test(plain)) throw new Error("Unsafe setting for Codex")
  return `'''${plain}'''`
}

function parse(output: string): unknown {
  try {
    return JSON.parse(output)
  } catch {
    return undefined
  }
}
