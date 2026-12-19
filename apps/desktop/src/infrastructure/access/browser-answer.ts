import { once } from "node:events"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"

/** The realm accepts one fixed address, so an agent or another program that signs in can hold its port. */
export class PortInUse extends Error {
  readonly port: string

  constructor(port: string) {
    super(`Port ${port} is in use`)
    this.port = port
  }
}

const PAGE = "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>Workbench</title>"
  + "<style>body{font:500 18px/1.5 \"Segoe UI\",system-ui,sans-serif;margin:15vh auto;max-width:32em;padding:0 24px;color:#fff3dd;background:#141415}</style>"
  + "<p>You can close this page and return to Workbench.</p></html>"
const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
}

interface Expected {
  readonly callback: string
  readonly state: string
}

/** Another sign-in of this Workbench still waits for the browser. */
export class SignInOpen extends Error {}

/** Waits for one answer of the member's browser at a time. */
export class BrowserSignIn {
  #waiting = false

  async wait(expected: Expected, open: () => Promise<void>, signal: AbortSignal): Promise<URLSearchParams> {
    if (this.#waiting) throw new SignInOpen()
    this.#waiting = true
    try {
      return await browserAnswer(expected, open, signal)
    } finally {
      this.#waiting = false
    }
  }
}

/**
 * Listens on this computer only, for one browser answer that carries the expected state. The page opens once the
 * port is ours, so the answer can't reach another program.
 */
async function browserAnswer({ callback, state }: Expected, open: () => Promise<void>, signal: AbortSignal): Promise<URLSearchParams> {
  const { hostname, port, host, pathname } = new URL(callback)
  const answer = Promise.withResolvers<URLSearchParams>()
  const server = createServer((request, response) => {
    const query = queryOf(request, host, pathname)
    if (query?.get("state") !== state) {
      reply(response, 404, "")
      return
    }
    reply(response, 200, PAGE)
    answer.resolve(query)
  })
  const stop = () => answer.reject(signal.reason)
  try {
    server.listen({ host: hostname, port: Number(port), exclusive: true })
    await once(server, "listening", { signal })
    signal.addEventListener("abort", stop)
    const [query] = await Promise.all([answer.promise, open()])
    return query
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") throw new PortInUse(port)
    throw error
  } finally {
    signal.removeEventListener("abort", stop)
    server.close()
    server.closeIdleConnections()
  }
}

/** A page elsewhere can make the browser call this port, so only a plain visit to the exact address counts. */
function queryOf(request: IncomingMessage, host: string, pathname: string): URLSearchParams | undefined {
  if (request.method !== "GET" || request.headers.host !== host || request.url === undefined) return undefined
  const url = new URL(request.url, `http://${host}`)
  return url.pathname === pathname ? url.searchParams : undefined
}

function reply(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, { ...HEADERS, connection: "close" }).end(body)
}
