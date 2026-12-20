import { createServer, type IncomingHttpHeaders, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import { metricSchema, type Metric, type MetricKind } from "@workbench/contracts"

interface Received {
  readonly method: string
  readonly headers: IncomingHttpHeaders
  readonly body: string
  /** What the collector answered. 0 stands for no answer at all. */
  readonly status: number
}

/** Takes usage events on this computer in place of a tracking service. */
export class Collector {
  /** 0 keeps the sender waiting. */
  status = 202
  /** Sends every request on to this address. */
  redirect: string | undefined
  readonly received: Received[] = []
  /** How many senders still wait for an answer. */
  waiting = 0
  readonly address: string
  readonly #server: Server

  private constructor(server: Server) {
    this.#server = server
    this.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/events`
  }

  static async start(): Promise<Collector> {
    const server = createServer()
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    const collector = new Collector(server)
    server.on("request", (request, response) => {
      const parts: Buffer[] = []
      request.on("data", (part: Buffer) => parts.push(part))
      request.on("end", () => {
        const status = collector.redirect === undefined ? collector.status : 307
        collector.received.push({ method: request.method ?? "", headers: request.headers, body: Buffer.concat(parts).toString("utf8"), status })
        if (status === 0) {
          collector.waiting += 1
          response.once("close", () => { collector.waiting -= 1 })
          return
        }
        response.writeHead(status, { ...(collector.redirect !== undefined && { location: collector.redirect }) }).end()
      })
    })
    return collector
  }

  /** The events it accepted. Reading them fails on anything Workbench may not send. */
  get events(): Metric[] {
    return this.received.filter(({ status }) => status === 202).map(({ body }) => metricSchema.parse(JSON.parse(body)))
  }

  kinds(): MetricKind[] {
    return this.events.map(({ kind }) => kind)
  }

  async stop(): Promise<void> {
    this.#server.closeAllConnections()
    await new Promise(resolve => this.#server.close(resolve))
  }
}
