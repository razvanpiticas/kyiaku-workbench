import { randomUUID } from "node:crypto"
import { mkdir, rm } from "node:fs/promises"
import type { Socket } from "node:net"
import { join } from "node:path"

import { SESSION_SWITCH, SESSION_VARIABLE, type Profile } from "@workbench/contracts"

import type { OpenSessionTools, SessionTools } from "../../application/session.ts"
import { SessionGate } from "./session-gate.ts"

/** The longest socket path macOS accepts. Linux allows four more. */
const MAX_SOCKET_PATH = 103

/** Serves one session's tools to every caller that proved it belongs there. */
export interface SessionServer {
  serve(caller: Socket): void
  close(): Promise<void>
}

interface SessionLinksDependencies {
  /** Holds one private folder for each running session. */
  readonly folder: string
  /** How this program starts again. */
  readonly program: { readonly file: string, readonly args: readonly string[] }
  readonly server: (profile: Profile) => SessionServer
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

  async open(profile: Profile): Promise<OpenSessionTools> {
    const { program, server: createServer, failed } = this.#deps
    const id = randomUUID()
    // Only this member can read it: by its mode here, by the profile's own access list on Windows.
    const folder = join(this.#deps.folder, id.slice(0, 8))
    const secretFolder = join(folder, "secret")
    await mkdir(secretFolder, { recursive: true, mode: 0o700 })
    const server = createServer(profile)
    const gate = new SessionGate(caller => {
      // The agent has read the secret by now. Its later programs get it from the agent's own memory.
      rm(secretFolder, { recursive: true, force: true }).catch(failed)
      server.serve(caller)
    })
    const close = async () => {
      await Promise.all([gate.close(), server.close()])
      await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(failed)
    }
    const address = addressOf(folder, id)
    try {
      await gate.listen(address)
    } catch (error) {
      await close()
      throw error
    }
    return {
      link: {
        file: program.file,
        args: [...program.args, SESSION_SWITCH, address],
        variable: { name: SESSION_VARIABLE, value: gate.secret },
        folder,
        secretFolder,
      },
      close,
    }
  }
}

function addressOf(folder: string, id: string): string {
  if (process.platform === "win32") return `\\\\.\\pipe\\workbench-session-${id}`
  const path = join(folder, "tools.sock")
  if (Buffer.byteLength(path) > MAX_SOCKET_PATH) throw new Error("The path of Workbench's data folder is too long for a session")
  return path
}
