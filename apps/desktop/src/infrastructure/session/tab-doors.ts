import { randomBytes, timingSafeEqual } from "node:crypto"
import { mkdir, rm } from "node:fs/promises"
import { createServer, type Server, type Socket } from "node:net"
import { delimiter, join } from "node:path"

import { TAB_KEY_VARIABLE, TAB_VARIABLE, typedAgentSchema, type AgentStart, type TypedAgent } from "@workbench/contracts"
import { ANSWER_TIMEOUT_MS, receive, send } from "@workbench/helper/conversation"
import { readVariable, windowsLine } from "@workbench/programs"

import type { JoinedAgent, TabDoor, TabDoors } from "../../application/sessions.ts"

/** Holds every variable of a shell. */
const MAX_REQUEST = 1024 * 1024
const KEY_BYTES = 32

/** The folder with Workbench's own claude and codex, which ask the window before they start the real ones. */
const COMMANDS_VARIABLE = "WORKBENCH_COMMANDS"
/** The program that asks, on systems without a launcher of its own, and its source if it runs from that. */
const PROGRAM_VARIABLE = "WORKBENCH_PROGRAM"
const SOURCE_VARIABLE = "WORKBENCH_SOURCE"

interface DoorsDependencies {
  /** Holds the sockets. Only this member can read it. */
  readonly folder: string
  /** Where Workbench's own claude and codex are. */
  readonly commands: string
  readonly program: { readonly file: string, readonly args: readonly string[] }
}

/**
 * Hears of an agent that is typed in a tab, on a pipe or socket of that tab. Its address is no secret, because any program
 * of the member can list the pipes of Windows. So it answers only a caller that brings the tab's key, which only the tab's
 * shell and its programs have, and only as long as no agent works in the tab. The agent and everything it starts no
 * longer know the address or the key.
 */
export class LocalTabDoors implements TabDoors {
  readonly #deps: DoorsDependencies

  constructor(deps: DoorsDependencies) {
    this.#deps = deps
  }

  async open(session: string, join: (typed: TypedAgent, left: AbortSignal) => Promise<JoinedAgent | undefined>): Promise<TabDoor> {
    const { folder, commands, program } = this.#deps
    const callers = new Set<Socket>()
    const key = randomBytes(KEY_BYTES).toString("hex")
    const server = createServer(caller => {
      callers.add(caller)
      caller.once("close", () => callers.delete(caller))
      void this.#answer(caller, key, join)
    })
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const address = addressOf(folder, session)
    await listen(server, address)
    const [source] = program.args
    return {
      variables: {
        [TAB_VARIABLE]: address, [TAB_KEY_VARIABLE]: key, [COMMANDS_VARIABLE]: commands, [PROGRAM_VARIABLE]: program.file,
        ...(source !== undefined && { [SOURCE_VARIABLE]: source }),
      },
      close: async () => {
        for (const caller of callers) caller.destroy()
        await new Promise<void>(resolve => server.close(() => resolve()))
        if (process.platform !== "win32") await rm(address, { force: true })
      },
    }
  }

  /** A caller that gets no answer starts its agent without Workbench. The reason is in the log already. */
  async #answer(caller: Socket, key: string, join: (typed: TypedAgent, left: AbortSignal) => Promise<JoinedAgent | undefined>): Promise<void> {
    const left = new AbortController()
    caller.once("close", () => left.abort())
    caller.setTimeout(ANSWER_TIMEOUT_MS, () => caller.destroy())
    try {
      const asked = typedAgentSchema.parse(await receive(caller, MAX_REQUEST)())
      const { [TAB_KEY_VARIABLE]: brought, ...variables } = asked.env
      if (!isKey(brought, key)) throw new Error("The caller doesn't know the tab's key")
      caller.setTimeout(0)
      const typed = { ...asked, env: variables }
      const env = this.#withoutWorkbench(typed.env)
      const joined = await join({ ...typed, env: { ...typed.env, ...env.path } }, left.signal)
      await send(caller, startOf(joined, typed, { ...env.gone, ...env.path }))
      caller.end()
    } catch {
      caller.destroy()
    }
  }

  /** The agent and its programs find the real commands only, and never the way to this tab. */
  #withoutWorkbench(env: TypedAgent["env"]): { readonly path: Record<string, string>, readonly gone: Record<string, null> } {
    const name = Object.keys(env).find(variable => variable === "PATH") ?? Object.keys(env).find(variable => variable.toUpperCase() === "PATH") ?? "PATH"
    const folders = (readVariable(env, "PATH") ?? "").split(delimiter)
    const path = folders.filter(folder => !isSame(folder, this.#deps.commands)).join(delimiter)
    return {
      path: { [name]: path },
      gone: Object.fromEntries([TAB_VARIABLE, TAB_KEY_VARIABLE, COMMANDS_VARIABLE, PROGRAM_VARIABLE, SOURCE_VARIABLE].map(variable => [variable, null])),
    }
  }
}

function startOf(joined: JoinedAgent | undefined, typed: TypedAgent, env: AgentStart["env"]): AgentStart {
  if (!joined) return { args: [], env }
  const { file, connection, problem } = joined
  const start = { env: { ...env, ...connection?.env }, ...(problem !== undefined && { notice: `${problem} It runs without Workbench's tools, with the connections of its own profile.` }) }
  const args = connection?.args ?? []
  if (process.platform !== "win32") return { ...start, file, args: [...args, ...connection?.typed ?? typed.args] }
  return { ...start, ...windowsLine({ file, args, env: typed.env }, connection?.typed ? { args: connection.typed } : typed) }
}

/** Compares in a time that doesn't tell how much of the key was right. */
function isKey(brought: string | undefined, key: string): boolean {
  const given = Buffer.from(brought ?? "")
  const own = Buffer.from(key)
  return given.length === own.length && timingSafeEqual(given, own)
}

/** Windows ignores the case of a path. */
function isSame(one: string, other: string): boolean {
  return process.platform === "win32" ? one.replaceAll("/", "\\").toLowerCase() === other.toLowerCase() : one === other
}

function addressOf(folder: string, session: string): string {
  return process.platform === "win32" ? `\\\\.\\pipe\\workbench-tab-${session}` : join(folder, `${session.slice(0, 8)}.tab`)
}

function listen(server: Server, address: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(address, resolve)
  })
}
