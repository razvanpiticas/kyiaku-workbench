import { randomUUID } from "node:crypto"
import { mkdir, rm } from "node:fs/promises"
import type { Socket } from "node:net"
import { join } from "node:path"

import { SESSION_SERVER, SESSION_SWITCH, type SessionDoor } from "@workbench/contracts"

import type { OpenSessionTools, SessionTools } from "../../application/sessions.ts"
import { SecretFile } from "./secret-file.ts"
import { SessionGate } from "./session-gate.ts"

/** The longest socket path macOS accepts. Linux allows four more. */
const MAX_SOCKET_PATH = 103

/** Serves one of a session's tool servers to every caller that proved it belongs there. */
export interface ToolDesk {
  serve(caller: Socket): void
  close(): Promise<void>
}

/** The tool servers of one agent in a tab: Workbench's own under `SESSION_SERVER`, and each product's under its id. */
export type SessionDesks = Readonly<Record<string, ToolDesk>>

interface OpenDoor {
  readonly door: SessionDoor
  close(): Promise<void>
}

interface SessionLinksDependencies {
  /** Holds one private folder for each agent at work. */
  readonly folder: string
  /** How this program starts again. */
  readonly program: { readonly file: string, readonly args: readonly string[] }
  readonly desks: (session: string) => SessionDesks
  readonly failed: (error: unknown) => void
}

/** Opens a private way from a started agent back to this window. */
export class SessionLinks implements SessionTools {
  readonly #deps: SessionLinksDependencies

  constructor(deps: SessionLinksDependencies) {
    this.#deps = deps
  }

  /** Removes what a crash left. No session runs at that moment. */
  async clear(): Promise<void> {
    await rm(this.#deps.folder, { recursive: true, force: true })
  }

  async open(session: string): Promise<OpenSessionTools> {
    const { program, desks, failed } = this.#deps
    const id = randomUUID()
    // Only this member can read it: by its mode here, by the profile's own access list on Windows.
    const folder = join(this.#deps.folder, id.slice(0, 8))
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const opening = await Promise.allSettled(Object.entries(desks(session)).map(([server, desk]) => this.#door(folder, id, server, desk)))
    const doors = opening.flatMap(result => result.status === "fulfilled" ? [result.value] : [])
    const close = async () => {
      await Promise.all(doors.map(door => door.close()))
      await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(failed)
    }
    const refused = opening.find(result => result.status === "rejected")
    if (refused) {
      await close()
      throw refused.reason
    }
    return { link: { file: program.file, folder, doors: doors.map(({ door }) => door) }, close }
  }

  /** Each tool server has an address and a secret of its own, so a secret that gets out opens nothing else. */
  async #door(folder: string, id: string, server: string, desk: ToolDesk): Promise<OpenDoor> {
    const { program, failed } = this.#deps
    const gate: SessionGate = new SessionGate(caller => {
      secretFile.follow(caller)
      desk.serve(caller)
    })
    const secretFile = new SecretFile(join(folder, `${server}.secret`), gate.secret, failed)
    const close = async () => {
      await Promise.all([gate.close(), desk.close(), secretFile.close()])
    }
    const address = addressOf(folder, id, server)
    const variable = { name: `WORKBENCH_${server === SESSION_SERVER ? "SESSION" : `SESSION_${server.toUpperCase()}`}`, value: gate.secret }
    try {
      await gate.listen(address)
    } catch (error) {
      await close()
      throw error
    }
    return { door: { server, args: [...program.args, SESSION_SWITCH, address, variable.name], variable, secretFile: () => secretFile.offer() }, close }
  }
}

function addressOf(folder: string, id: string, server: string): string {
  if (process.platform === "win32") return `\\\\.\\pipe\\workbench-session-${id}-${server}`
  const path = join(folder, `${server}.sock`)
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH) throw new Error("The path of Workbench's data folder is too long for a session")
  return path
}
