import type { Duplex } from "node:stream"

import type { Server } from "@modelcontextprotocol/server"
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio"

/** Serves one tool server of a session to every caller, until the session ends. */
export class Desk {
  readonly #createServer: () => Server | Promise<Server>
  readonly #failed: (error: unknown) => void
  /** Everyone who is connected, with the server that answers them once they said who they are. */
  readonly #callers = new Map<Duplex, Server | undefined>()

  constructor(createServer: () => Server | Promise<Server>, failed: (error: unknown) => void) {
    this.#createServer = createServer
    this.#failed = failed
  }

  /** Talks to one caller that already proved to belong to this session, until either side leaves. */
  serve(caller: Duplex): void {
    this.#callers.set(caller, undefined)
    const connection = serveStdio(async () => {
      const server = await this.#createServer()
      if (this.#callers.has(caller)) this.#callers.set(caller, server)
      return server
    }, { transport: new StdioServerTransport(caller, caller), onerror: this.#failed })
    caller.once("close", () => {
      this.#leave(caller)
      void connection.close()
    })
  }

  /** Asks every agent to read the list of tools again. */
  toolsChanged(): void {
    for (const server of this.#callers.values()) server?.sendToolListChanged().catch(this.#failed)
  }

  /** Cuts everyone off at once, and ends what still runs for them. */
  close(): void {
    for (const caller of [...this.#callers.keys()]) {
      this.#leave(caller)
      caller.destroy()
    }
  }

  /**
   * Ends the server itself. The connection around it first says goodbye to a caller that listens for changes, and would
   * wait for one that no longer reads without end.
   */
  #leave(caller: Duplex): void {
    const server = this.#callers.get(caller)
    this.#callers.delete(caller)
    server?.close().catch(this.#failed)
  }
}
