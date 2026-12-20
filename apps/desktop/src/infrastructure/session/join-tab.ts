import { once } from "node:events"
import { connect } from "node:net"
import { text } from "node:stream/consumers"

import { AGENT, AGENT_COMMAND, agentStartSchema, type AgentStart, type TypedAgent } from "@workbench/contracts"
import { receive, send } from "@workbench/helper/conversation"

/** The answer holds every setting of the agent's session. */
const MAX_ANSWER = 1024 * 1024

/**
 * Asks the window what to start for an agent that was typed in a tab, and answers it as commands for /bin/sh, which then
 * becomes the agent. The typed arguments come on the standard input, each with a zero behind it, because Chromium reads
 * the ones on its command line itself.
 */
export async function joinTab([address, command, pid]: readonly (string | undefined)[]): Promise<string> {
  const agent = Object.values(AGENT).find(tool => AGENT_COMMAND[tool] === command)
  if (address === undefined || !agent) throw new Error("This program belongs to a tab of Workbench")
  const typed: TypedAgent = {
    agent, pid: Number(pid), folder: process.cwd(), args: (await text(process.stdin)).split("\0").slice(0, -1),
    env: Object.fromEntries(Object.entries(process.env).flatMap(([name, value]) => value === undefined ? [] : [[name, value]])),
  }
  const socket = connect(address)
  await once(socket, "connect")
  const next = receive(socket, MAX_ANSWER)
  await send(socket, typed)
  const start = agentStartSchema.parse(await next())
  socket.destroy()
  return commandsFor(start, AGENT_COMMAND[agent])
}

function commandsFor({ file, args, env, notice }: AgentStart, command: string): string {
  if (file === undefined) return `echo ${quoted(`${command}: command not found`)} >&2; exit 127`
  const variables = Object.entries(env).map(([name, value]) => value === null ? `unset ${name}` : `export ${name}=${quoted(value)}`)
  return [
    ...variables,
    ...notice === undefined ? [] : [`echo ${quoted(notice)} >&2`],
    `exec ${[file, ...args].map(quoted).join(" ")}`,
  ].join("\n")
}

function quoted(word: string): string {
  return `'${word.replaceAll("'", "'\\''")}'`
}
