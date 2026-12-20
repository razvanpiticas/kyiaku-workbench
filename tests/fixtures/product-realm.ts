import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import { PRODUCTS, type ProductDescriptor } from "@workbench/products"

import { ProductRecords } from "./product-records.ts"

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

/** A project with the records that a read of it answers. */
export interface FakeProject {
  readonly id: string
  readonly name: string
  readonly records: readonly string[]
  /** Nobody works in it any more. */
  readonly closed?: boolean
  /** The product refuses this project although it names it. Only Mentat tells a project like that apart. */
  readonly forbidden?: boolean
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
  readonly referenceCode?: string
  readonly title?: string | null
  readonly entryId?: string
  readonly bodyMarkdown?: string
  readonly pageNumber?: number
}

const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`
const ACCOUNT = "agent@example.test"
/** The signed-in member, by the identifier the product's sign-in realm gave the account. */
export const MEMBER_ID = "f3c5a2f0-2f5d-4d1c-9a6e-0d6c8f5b7a21"
/** Only the middle part says something. Nothing here checks a signature. */
const tokenOf = (account: string, signature: string) =>
  `header.${Buffer.from(JSON.stringify({ sub: account, preferred_username: ACCOUNT })).toString("base64url")}.${signature}`
const json = (value: unknown, status = 200): Answer => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify(value) })
const html = (body: string): Answer => ({ headers: { "content-type": "text/html; charset=utf-8" }, body: `<!doctype html><title>Product</title>${body}` })
/** A tool the way both servers describe theirs. */
const described = (name: string, fields: readonly string[], annotations?: object) => ({
  name, description: `${name} does what it says.`, ...(annotations && { annotations }),
  inputSchema: {
    type: "object",
    ...(fields.length > 0 && {
      properties: { request: { type: "object", properties: Object.fromEntries(fields.map(field => [field, { type: "string" }])) } },
      required: ["request"],
    }),
  },
})
const READS = { readOnlyHint: true, destructiveHint: false }
const CHANGES = { readOnlyHint: false, destructiveHint: false }
const redirect = (location: string): Answer => ({ status: 302, headers: { location } })

/** Stands in for one product: its site, its sign-in realm and its agent server. */
export class ProductRealm {
  readonly product: ProductDescriptor
  member: Member = "signedOut"
  agent: Agent = "ready"
  /** What every project of the product has scheduled. A project without one isn't listed. */
  routines: readonly FakeRoutine[] = []
  /** Projects with records, beside those that have routines. */
  projects: readonly FakeProject[] = []
  /** Titles an agent changed, in order. */
  readonly changed: string[] = []
  /** Projects on one page, which is how Mentat lists them. */
  pageSize = 200
  /** Name of a project that is archived. Only Fuseki has any. */
  archived: string | undefined
  /** Name of a tool that fails. */
  brokenTool: string | undefined
  /** Name of a tool that runs, while its answer gets lost on the way. */
  lost: string | undefined
  /** Name of a tool whose request gets lost on the way, so it never runs. */
  dropped: string | undefined
  /** Every record of the product. An agent's change adds its own. */
  readonly records: ProductRecords
  /** False for an account that isn't allowed to delete. */
  mayDelete = true
  /** Who gave the agent its access, and who is signed in on the site. */
  account = MEMBER_ID
  siteAccount = MEMBER_ID
  /** Body of every page under /dashboard that isn't a record's own. */
  page = "<h1>Product page</h1>"
  /** Requests whose address matches get an error with a page of its own. */
  broken: RegExp | undefined
  brokenStatus = 503
  /** Seconds until an agent's token ends. */
  expiresIn = 300
  readonly calls: Call[] = []
  /** The project that the member looked at last, as the site remembers it. */
  #chosen: string | undefined
  /** Refresh tokens handed out so far. Only the latest one works. */
  #tokens = 0

  constructor(id: string) {
    const product = PRODUCTS.find(candidate => candidate.id === id)
    if (!product) throw new Error(`Unknown product ${id}`)
    this.product = product
    this.records = new ProductRecords(id === "mentat")
  }

  /** The tool that makes an ordinary change, which takes a project and a title. */
  get change(): string {
    return this.product.id === "mentat" ? "add_entry" : "create_work_item"
  }

  /** Every ordinary change this product takes from an agent. */
  get changes(): string[] {
    return this.product.id === "mentat" ? [this.change, "update_entry"] : [this.change, "update_work_item", "add_comment"]
  }

  /** The address of a record as the product hands it out. */
  addressOf(entity: string): string {
    const path = { mentat: `business-intelligence/entries/${entity}?project=${this.projects[0]?.id}`, fuseki: `items/${entity}`, benevox: `studio/videos/${entity}` }
    return `${this.product.origin}/dashboard/${path[this.product.id as keyof typeof path]}`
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
    if (address === session) return json(this.member === "signedOut" ? null : { user: {}, accessToken: tokenOf(this.siteAccount, "site-token") })
    if (address === membership) return this.#membership()
    if (url.pathname.endsWith("/me/selection")) return json({ projectId: this.#project ?? null })
    if (url.origin === identity.origin && url.pathname.startsWith(identity.path)) return this.#identity(url, body)
    if (url.origin === origin) return this.#site(url)
    if (url.origin === new URL(membership).origin) return this.#record(decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf("/") + 1)), url)
    return { status: 404 }
  }

  /** What the site's own service says about one record. */
  #record(entity: string, { pathname }: URL): Answer {
    const record = this.records.get(entity)
    if (record?.gone === "forbidden") return { status: 403 }
    const named = /\/projects\/([^/]+)\//.exec(pathname)?.[1]
    if (record?.project !== undefined && named !== undefined && named !== record.project) return { status: 404 }
    // Only Fuseki calls a missing record a broken rule.
    if (!record || record.gone === "missing") return { status: this.product.id === "fuseki" ? 409 : 404 }
    return json({ [this.product.id === "benevox" ? "displayTitle" : "title"]: record.title })
  }

  /** Like the real sites, the page arrives empty and draws its record a moment later. */
  #ownPage(entity: string): Answer {
    const record = this.records.get(entity)
    const elsewhere = record?.project !== undefined && record.project !== this.#project
    const content = !record || record.gone || elsewhere ? "<h1>There is no such record</h1>" : record.draws ?? `<main data-entity="${entity}"><h1>${record.title}</h1><p>Own page</p></main>`
    return html(`<div id="app">Loading</div><script>setTimeout(() => { document.getElementById("app").innerHTML = ${JSON.stringify(content).replaceAll("<", "\\u003c")} }, 200)</script>`)
  }

  get #project(): string | undefined {
    return this.#chosen ?? this.projects[0]?.id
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
    const { origin, identity, focus } = this.product
    const record = focus.recordAt(url)
    // Like the real sites, which send a doubled slash on to the plain address.
    if (url.pathname.startsWith("//")) return { status: 308, headers: { location: url.pathname.replace(/^\/+/, "/") } }
    switch (url.pathname) {
      case "/login":
        // The real page also starts the sign-in from a script, with a request that isn't a read.
        return html(`<script>fetch("/api/auth/signin/keycloak", { method: "POST" }).then(() => location.replace("${identity.origin}${identity.path}auth"))</script>`)
      case "/api/auth/signin/keycloak": return json({ url: `${identity.origin}${identity.path}auth` })
      case "/onboarding": return html("<h1>Create your organisation</h1>")
      case "/": return html("<h1>Public page</h1>")
      case "/dashboard/export": return { headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=export.csv" }, body: "a,b" }
      default:
        if (this.member === "signedOut") return redirect(`${origin}/login`)
        if (this.member === "noOrganisation") return redirect(`${origin}/onboarding`)
        // An address with a project makes it the one that the site remembers.
        this.#chosen = url.searchParams.get("project") ?? this.#chosen
        return record ? this.#ownPage(record.entity) : html(this.page)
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
    return json({ access_token: tokenOf(this.account, "signature"), token_type: "Bearer", expires_in: this.expiresIn, refresh_token: `refresh-${this.#tokens}` })
  }

  /** Reads, ordinary changes and what an agent must never get, the last two because Workbench doesn't know them. */
  #tools() {
    const mentat = this.product.id === "mentat"
    const project = mentat ? "projectId" : "projectKey"
    return [
      described("server_info", [], READS),
      ...mentat ? [described("list_portfolios", ["pageSize"], READS)] : [],
      described("list_projects", mentat ? ["portfolioId"] : [], READS),
      described("list_routines", [project], READS),
      described("list_work_items", [project], READS),
      described("get_work_item", ["referenceCode"], READS),
      described("get_insight", ["recordId"], READS),
      ...mentat ? [described("get_history", [project, "recordId"], READS)] : [],
      described(this.change, [project, "title"], CHANGES),
      ...mentat
        ? [described("update_entry", [project, "entryId", "title"], CHANGES), described("retire_entry", [project], CHANGES), described("create_routine", [project], CHANGES)]
        : [described("update_work_item", ["referenceCode", "title"], CHANGES), described("add_comment", ["referenceCode", "bodyMarkdown"], CHANGES), described("close_sprint", [project], CHANGES)],
      // The run and the change set of an approved delete belong to Workbench alone, and no agent gets their tools.
      ...(mentat ? ["start_run", "end_run"] : ["start_change_set", "complete_change_set"]).map(name => described(name, [project], CHANGES)),
      ...this.mayDelete ? [described(mentat ? "delete_entry" : "delete_work_item", ["everything the product takes"], { readOnlyHint: false, destructiveHint: true })] : [],
      described("purge", [project]),
      described("get_access_token", [], READS),
    ]
  }

  #use(tool: string, { projectId, projectKey, referenceCode, entryId, title }: ToolRequest): { value: unknown, isError: boolean } {
    const key = projectId ?? projectKey ?? referenceCode?.split("-")[0]
    const project = this.projects.find(({ id }) => id === key)
    if (!project) return { value: { code: "CONFLICT", message: `There is no project '${key}' in this organisation` }, isError: true }
    if (project.forbidden) return { value: { code: "FORBIDDEN", message: `${project.records.length} records in ${project.name}` }, isError: true }
    if (!this.changes.includes(tool)) return { value: { records: project.records }, isError: false }
    const mentat = this.product.id === "mentat"
    const number = this.records.next
    const entity = (mentat ? entryId : referenceCode) ?? (mentat ? uuid(number) : `${project.id}-${number}`)
    const name = title ?? this.records.get(entity)?.title ?? ""
    this.changed.push(name)
    if (tool === "add_comment") return { value: { commentId: uuid(number), bodyMarkdown: "Said" }, isError: false }
    this.records.set(entity, { title: name })
    const value = mentat
      ? { id: entity, referenceCode: `CS-${number}`, title: name, webUrl: this.addressOf(entity), canvasVersion: number }
      : { body: { referenceCode: entity, title: name }, version: number }
    return { value, isError: false }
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
        if (mentat) return page([...projects.map((name, index) => ({ id: uuid(index), name })), ...this.projects.map(({ id, name, closed }) => ({ id, name, status: closed ? "Killed" : "Active" }))])
        return bare([
          ...projects.map((name, index) => ({ projectId: uuid(index), key: `P${index}`, name, archivedAtUtc: name === this.archived ? "2026-01-01T00:00:00+00:00" : null })),
          ...this.projects.map(({ id, name, closed }) => ({ projectId: uuid(0), key: id, name, archivedAtUtc: closed ? "2026-01-01T00:00:00+00:00" : null })),
        ])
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
    if (message.method === "tools/list") return answer({ tools: this.agent === "noPermission" ? [] : this.#tools() })
    if ((this.agent === "forbidden" && tool !== undefined) || (this.agent === "noPermission" && tool !== undefined && tool !== "server_info")) return refuse(-32600, "Access forbidden: This tool requires authorization.")
    if (tool === "server_info") {
      return content({ name: "Product", endpoint: "/mcp", tools: this.agent === "noPermission" ? [] : ["server_info", "list_projects", "list_portfolios", "list_routines"] })
    }
    if (tool !== undefined && tool === this.brokenTool) return content({ code: "UPSTREAM_UNAVAILABLE" }, true)
    if (tool !== undefined && tool === this.dropped) return { status: 502 }
    const record = tool === undefined ? undefined : this.records.use(tool, message.params?.arguments?.request ?? {})
    if (record) return tool === this.lost ? { status: 502 } : content(record.value, record.isError)
    if (tool === "list_work_items" || tool === "get_work_item" || (tool !== undefined && this.changes.includes(tool))) {
      const { value, isError } = this.#use(tool, message.params?.arguments?.request ?? {})
      if (tool === this.lost) return { status: 502 }
      return content(value, isError)
    }
    // The id alone decides, whatever else the request says.
    if (tool === "get_insight" || tool === "get_history") return content({ records: ["A record of another project"] })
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
  /** Requests whose address matches take effect at once, and their answers take this long. */
  slow: { readonly match: RegExp, readonly milliseconds: number } | undefined
  #held: { readonly match: RegExp, readonly released: Promise<undefined> } | undefined
  /** Addresses of the requests whose answers are held back by `slow` or `hold` at this moment. */
  readonly pending: string[] = []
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
        const wait = this.#held?.match.test(address) ? this.#held.released
          : this.slow?.match.test(address) ? new Promise(resolve => setTimeout(resolve, this.slow?.milliseconds)) : undefined
        if (wait) {
          this.pending.push(address)
          await wait
          this.pending.splice(this.pending.indexOf(address), 1)
        }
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

  /** Requests whose address matches take effect at once, and their answers wait until the returned function runs. */
  hold(match: RegExp): () => void {
    const { promise, resolve } = Promise.withResolvers<undefined>()
    this.#held = { match, released: promise }
    return () => {
      this.#held = undefined
      resolve(undefined)
    }
  }

  stop(): void {
    this.#server.close()
    this.#server.closeAllConnections()
  }

  async #answer(method: string, address: string, body: string): Promise<Answer> {
    return realmOf(this.#realms, address)?.answer(method, address, body) ?? { status: 404 }
  }
}

/** The product that an address belongs to, whether it is its site, its sign-in realm, its services or its agent server. */
export function realmOf(realms: readonly ProductRealm[], address: string): ProductRealm | undefined {
  return realms.find(({ product: { origin, identity, membership, agentAccess } }) =>
    [origin, `${identity.origin}${identity.path}`, new URL(membership).origin, agentAccess?.endpoint].some(prefix => prefix !== undefined && address.startsWith(prefix)))
}

/** The body of a request. */
export async function read(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString("utf8")
}
