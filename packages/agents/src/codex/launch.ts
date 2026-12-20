import { APPROVAL_TIME_MS, SESSION_SERVER } from "@workbench/contracts"
import { z } from "zod"

import type { LaunchRequest } from "../agent-adapter.ts"
import { SetupFailure } from "../failure.ts"
import { run, type Command } from "../process.ts"
import { reachesServer } from "../product-bridge.ts"

/** Codex lists a server with any other name too, but never starts it. */
const STARTABLE = /^[\w:@/.-]+$/

/** A delete answers only once the member decided, and the product may need two more minutes. Codex gives up after five by itself. */
const CALL_LIMIT_S = APPROVAL_TIME_MS / 1000 + 120

const serversSchema = z.array(z.object({
  name: z.string(),
  transport: z.union([
    z.object({ url: z.string() }),
    z.object({ command: z.string(), args: z.array(z.string()), env: z.record(z.string(), z.string()).nullish() }),
  ]),
}))
type Transport = z.infer<typeof serversSchema>[number]["transport"]

/**
 * Settings on the command line count for this session only and leave Codex's own file alone. Codex gives a tool server
 * just the variables it is told to, by name, so the secret stands in no argument. Its shell commands get every variable,
 * so this one is emptied for them.
 */
export async function launchCodex({ host, command, link, signal }: LaunchRequest): Promise<Command> {
  const servers = await productServers({ ...command, args: ["mcp", "list", "--json"] }, host.productServers, signal)
  // A plugin's server has no settings of its own here, so its address or program has to come along.
  const off = servers.map(({ name, transport }) =>
    `'${name}'={${"url" in transport ? `url=${text(transport.url)}` : `command=${text(transport.command)}`},enabled=false}`)
  const settings = {
    // Codex splits the name of a setting at every dot, so the names stand in a value. It replaces what came before it.
    ...(off.length > 0 && { mcp_servers: `{${off.join()}}` }),
    [`mcp_servers.${SESSION_SERVER}.command`]: text(link.file),
    [`mcp_servers.${SESSION_SERVER}.args`]: `[${link.args.map(text).join()}]`,
    [`mcp_servers.${SESSION_SERVER}.env_vars`]: `[${text(link.variable.name)}]`,
    [`shell_environment_policy.set.${link.variable.name}`]: text(""),
    [`mcp_servers.${SESSION_SERVER}.tool_timeout_sec`]: String(CALL_LIMIT_S),
  }
  return {
    ...command,
    env: { ...command.env, [link.variable.name]: link.variable.value },
    // Without the first one Codex leaves a server running after the session and hands it to the next one.
    args: ["--no-daemon", ...Object.entries(settings).flatMap(([name, value]) => ["-c", `${name}=${value}`])],
  }
}

/** The connections to a product that the member's profile and its plugins already have. */
async function productServers(listing: Command, origins: readonly string[], signal: AbortSignal): Promise<z.infer<typeof serversSchema>> {
  const { code, stdout } = await run(listing, signal)
  const servers = code === 0 ? serversSchema.safeParse(parse(stdout)) : undefined
  if (!servers?.success) {
    throw new SetupFailure("invalid", "Workbench couldn't read the tool servers of your Codex profile, so it can't keep them apart from this session.", "retry")
  }
  return servers.data.filter(({ name, transport }) => STARTABLE.test(name) && reachesProduct(transport, origins))
}

function reachesProduct(transport: Transport, origins: readonly string[]): boolean {
  if ("url" in transport) return URL.canParse(transport.url) && origins.includes(new URL(transport.url).origin)
  const { command, args, env } = transport
  return reachesServer({ command, args, env: env ?? {} }, origins)
}

/** A text value in Codex's own notation that needs no double quote and no backslash, which shells would read themselves. */
function text(value: string): string {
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
