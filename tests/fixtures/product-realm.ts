import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import { PRODUCTS, type ProductDescriptor } from "@workbench/products"

/** Whose session the fake site holds, and what the product thinks of it. */
type Member =
  | "signedOut" | "member" | "noOrganisation" | "unknownOrganisation"
  /** Removed from the organisation. The token still names it, so the site keeps opening its pages. */
  | "revoked"

/** How the product treats an agent that comes with its own access. */
type Agent = "ready" | "noPermission" | "noOrganisation" | "forbidden" | "ended"

/** A routine as a person set it up in the product. */
export interface FakeRoutine {
  readonly project: string
  readonly name: string
  readonly schedule: string
  readonly timeZone: string
  readonly isEnabled: boolean
}

interface Answer {
  readonly status?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}

/** Lists every request without its body, so a test can prove that nothing was written. */
export interface Call {
  readonly method: string
  readonly url: string
  /** Name of the product tool an agent request called. */
  readonly tool?: string
}

interface ToolRequest {
  readonly projectId?: string
  readonly projectKey?: string
  readonly pageNumber?: number
}

const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`
const ACCOUNT = "agent@example.test"
const json = (value: unknown, status = 200): Answer => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify(value) })
const html = (body: string): Answer => ({ headers: { "content-type": "text/html; charset=utf-8" }, body: `<!doctype html><title>Product</title>${body}` })
const redirect = (location: string): Answer => ({ status: 302, headers: { location } })

/** Stands in for one product: its site, its sign-in realm and its agent server. */
export class ProductRealm {
  readonly product: ProductDescriptor
  member: Member = "signedOut"
  agent: Agent = "ready"
  /** What every project of the product has scheduled. A project without one isn't listed. */
  routines: readonly FakeRoutine[] = []
  /** Projects on one page, which is how Mentat lists them. */
  pageSize = 200
  /** Name of a project that is archived. Only Fuseki has any. */
  archived: string | undefined
  /** Name of a tool that fails. */
  brokenTool: string | undefined
  /** Body of every page under /dashboard. */
  page = "<h1>Product page</h1>"
  /** Requests whose address matches get an error with a page of its own. */
  broken: RegExp | undefined
  brokenStatus = 503
  readonly calls: Call[] = []
  /** Refresh tokens handed out so far. Only the latest one works. */
  #tokens = 0

  constructor(id: string) {
    const product = PRODUCTS.find(candidate => candidate.id === id)
    if (!product) throw new Error(`Unknown product ${id}`)
    this.product = product
  }

  /** Answers like the network would. */
  readonly fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    init?.signal?.throwIfAborted()
    const { status = 200, headers = {}, body } = await this.answer(init?.method ?? "GET", String(input), typeof init?.body === "string" ? init.body : String(init?.body ?? ""))
    return new Response(status === 202 ? null : body ?? "", { status, headers })
  }

  async answer(method: string, address: string, body: string): Promise<Answer> {
    const url = new URL(address)
    const { origin, identity, session, membership, agentAccess } = this.product
    if (address === agentAccess?.endpoint) return this.#mcp(method, address, body)
    this.calls.push({ method, url: `${url.origin}${url.pathname}` })
    if (this.broken?.test(address)) return { ...html(`<h1>Error ${this.brokenStatus}</h1>`), status: this.brokenStatus }
    if (address === session) return json(this.member === "signedOut" ? null : { user: {}, accessToken: "site-token" })
    if (address === membership) return this.#membership()
    if (url.origin === identity.origin && url.pathname.startsWith(identity.path)) return this.#identity(url, body)
    if (url.origin === origin) return this.#site(url)
    return { status: 404 }
  }

  #membership(): Answer {
    switch (this.member) {
      case "signedOut": return { status: 401 }
      case "member": return json({ hasTenant: true })
      case "revoked":
      case "noOrganisation": return json({ hasTenant: false })
      case "unknownOrganisation": return json({ title: "The organisation's rules do not allow this" }, 409)
    }
  }

  #site(url: URL): Answer {
    const { origin, identity } = this.product
    switch (url.pathname) {
      case "/login":
        // The real page also starts the sign-in from a script.
        return html(`<script>location.replace("${identity.origin}${identity.path}auth")</script>`)
      case "/onboarding": return html("<h1>Create your organisation</h1>")
      case "/": return html("<h1>Public page</h1>")
      case "/dashboard/export": return { headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=export.csv" }, body: "a,b" }
      default:
        if (this.member === "signedOut") return redirect(`${origin}/login`)
        return this.member === "noOrganisation" ? redirect(`${origin}/onboarding`) : html(this.page)
    }
  }

  #identity(url: URL, body: string): Answer {
    const { identity, home } = this.product
    const issuer = `${identity.origin}${identity.path.slice(0, -1)}`
    switch (url.pathname.slice(identity.path.length)) {
      case "auth":
        return html(`<h1>Sign in</h1><a id="continue" href="${identity.origin}${identity.path}finish">Continue</a>
          <a id="google" href="${identity.origin}${identity.path}broker/google/login">Google</a>
          <a id="other" href="https://accounts.example.test/oauth2">Other</a>
          <form method="post" action="${identity.origin}${identity.path}authenticate"><button id="wrong">Wrong password</button></form>`)
      case "authenticate": return html("<h1>Invalid password</h1>")
      case "finish":
        if (this.member === "signedOut") this.member = "member"
        return redirect(home)
      case ".well-known/openid-configuration":
        return json({
          issuer,
          authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
          token_endpoint: `${issuer}/protocol/openid-connect/token`,
          jwks_uri: `${issuer}/protocol/openid-connect/certs`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          authorization_response_iss_parameter_supported: true,
        })
      case "protocol/openid-connect/token": return this.#token(new URLSearchParams(body))
      default: return { status: 404 }
    }
  }

  #token(request: URLSearchParams): Answer {
    const refreshed = request.get("grant_type") === "refresh_token"
    if (refreshed && (this.agent === "ended" || request.get("refresh_token") !== `refresh-${this.#tokens}`)) {
      return json({ error: "invalid_grant" }, 400)
    }
    this.#tokens += 1
    const claims = Buffer.from(JSON.stringify({ sub: "agent", preferred_username: ACCOUNT })).toString("base64url")
    return json({ access_token: `header.${claims}.signature`, token_type: "Bearer", expires_in: 300, refresh_token: `refresh-${this.#tokens}` })
  }

  /** The shapes of the real servers. This one speaks an older version of the protocol, which wraps a bare list. */
  #list(tool: string, { projectId, projectKey, pageNumber = 1 }: ToolRequest): unknown {
    const projects = [...new Set(this.routines.map(({ project }) => project))]
    const page = <Item>(items: readonly Item[]) =>
      ({ items: items.slice((pageNumber - 1) * this.pageSize, pageNumber * this.pageSize), pageNumber, pageSize: this.pageSize, totalCount: items.length })
    const bare = (rows: readonly unknown[]) => ({ result: rows })
    const mentat = this.product.id === "mentat"
    switch (tool) {
      case "list_portfolios": return page([{ id: uuid(0), name: "Portfolio" }])
      case "list_projects":
        if (mentat) return page(projects.map((name, index) => ({ id: uuid(index), name })))
        return bare(projects.map((name, index) => ({ projectId: uuid(index), key: `P${index}`, name, archivedAtUtc: name === this.archived ? "2026-01-01T00:00:00+00:00" : null })))
      case "list_routines": {
        const project = projects.find((_name, index) => mentat ? projectId === uuid(index) : projectKey === `P${index}`)
        return bare(this.routines.flatMap(({ project: owner, ...routine }, index) =>
          owner === project ? [{ ...routine, [mentat ? "id" : "routineId"]: uuid(index), instructions: "Do it" }] : []))
      }
      default: throw new Error(`The fake ${this.product.label} has no ${tool}`)
    }
  }

  #mcp(method: string, url: string, body: string): Answer {
    if (method !== "POST") {
      this.calls.push({ method, url })
      return { status: 405 }
    }
    if (this.agent === "noOrganisation") return { status: 403 }
    const message = JSON.parse(body) as { id?: number, method: string, params?: { name?: string, protocolVersion?: string, arguments?: { request?: ToolRequest } } }
    const tool = message.method === "tools/call" ? message.params?.name : undefined
    this.calls.push({ method, url, ...(tool !== undefined && { tool }) })
    if (message.id === undefined) return { status: 202 }
    const answer = (result: unknown) => json({ jsonrpc: "2.0", id: message.id, result })
    const refuse = (code: number, text: string) => json({ jsonrpc: "2.0", id: message.id, error: { code, message: text } })
    const content = (value: unknown, isError = false) => answer({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError })
    if (message.method === "initialize") {
      return answer({ protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "Product", version: "1" } })
    }
    if (tool === "server_info") {
      if (this.agent === "forbidden") return refuse(-32600, "Access forbidden: This tool requires authorization.")
      return content({ name: "Product", endpoint: "/mcp", tools: this.agent === "noPermission" ? [] : ["server_info", "list_projects", "list_portfolios", "list_routines"] })
    }
    if (tool !== undefined && tool === this.brokenTool) return content({ code: "UPSTREAM_UNAVAILABLE" }, true)
    if (tool !== undefined) return content(this.#list(tool, message.params?.arguments?.request ?? {}))
    return refuse(-32601, "Method not found")
  }
}

/** Lets the app, which runs in another process, reach the fake products. */
export class RealmServer {
  readonly #server: Server
  readonly #realms: readonly ProductRealm[]
  /** Requests whose address matches stay unanswered. */
  silent: RegExp | undefined
  /** Addresses of the requests that stayed unanswered. */
  readonly unanswered: string[] = []

  private constructor(realms: readonly ProductRealm[]) {
    this.#realms = realms
    this.#server = createServer((request, response) => {
      void read(request).then(async body => {
        const address = String(request.headers["x-address"])
        if (this.silent?.test(address)) {
          this.unanswered.push(address)
          return
        }
        const { status = 200, headers = {}, body: text } = await this.#answer(request.method ?? "GET", address, body)
        response.writeHead(status, { ...headers }).end(text)
      })
    })
  }

  static async start(realms: readonly ProductRealm[]): Promise<RealmServer> {
    const server = new RealmServer(realms)
    await new Promise<void>(resolve => server.#server.listen(0, "127.0.0.1", resolve))
    return server
  }

  get address(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/`
  }

  stop(): void {
    this.#server.close()
    this.#server.closeAllConnections()
  }

  async #answer(method: string, address: string, body: string): Promise<Answer> {
    for (const realm of this.#realms) {
      const { origin, identity, membership, agentAccess } = realm.product
      const mine = [origin, `${identity.origin}${identity.path}`, membership, agentAccess?.endpoint]
      if (mine.some(prefix => prefix !== undefined && address.startsWith(prefix))) return realm.answer(method, address, body)
    }
    return { status: 404 }
  }
}

async function read(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString("utf8")
}
