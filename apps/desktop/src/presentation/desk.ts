import type { Duplex } from "node:stream"

import type { Server } from "@modelcontextprotocol/server"
import { serveStdio, StdioServerTransport, type StdioServerHandle } from "@modelcontextprotocol/server/stdio"

/** Serves one tool server of a session to every caller, until the session ends. */
export class Desk {
  readonly #createServer: () => Server | Promise<Server>
  readonly #failed: (error: unknown) => void
  readonly #connections = new Set<StdioServerHandle>()
  readonly #servers = new Set<Server>()

  constructor(createServer: () => Server | Promise<Server>, failed: (error: unknown) => void) {
    this.#createServer = createServer
    this.#failed = failed
  }

  /** Talks to one caller that already proved to belong to this session, until either side leaves. */
  serve(caller: Duplex): void {
    let server: Server | undefined
    const connection = serveStdio(async () => {
      server = await this.#createServer()
      if (!caller.destroyed) this.#servers.add(server)
      return server
    }, { transport: new StdioServerTransport(caller, caller), onerror: this.#failed })
    this.#connections.add(connection)
    caller.once("close", () => {
      this.#connections.delete(connection)
      if (server) this.#servers.delete(server)
      void connection.close()
    })
  }

  /** Asks every agent to read the list of tools again. */
  toolsChanged(): void {
    for (const server of this.#servers) server.sendToolListChanged().catch(this.#failed)
  }

  async close(): Promise<void> {
    await Promise.all([...this.#connections].map(connection => connection.close()))
  }
}
