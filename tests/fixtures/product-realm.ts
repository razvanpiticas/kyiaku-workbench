import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import { PRODUCTS, readToken, type ProductDescriptor, type RoutineRunnerAddress } from "@workbench/products"

import { ProductRecords } from "./product-records.ts"
import { placeId, ProductRunner, type FakeRoutine } from "./product-runner.ts"
import { ProductVideos } from "./product-videos.ts"

/** Whose session the fake site holds, and what the product thinks of it. */
type Member =
  | "signedOut" | "member" | "noOrganisation" | "unknownOrganisation"
  /** Removed from the organisation. The token still names it, so the site keeps opening its pages. */
  | "revoked"

/** How the product's tool server treats the account that is signed in on its site. */
type Agent = "ready" | "noPermission" | "noOrganisation" | "forbidden"

/** An account that can sign in on the fake site. */
export interface FakeAccount {
  readonly id: string
  readonly name: string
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

/** How the fake site answers an event of the navigation contract. */
type Reply = "answers" | "refuses" | "silent"

/** Lists every request without its body, so a test can prove that nothing was written. */
export interface Call {
  readonly method: string
  readonly url: string
  /** Name of the product tool an agent request called. */
  readonly tool?: string
  /** The account whose token came with it. */
  readonly account?: string
}

interface ToolRequest {
  readonly projectId?: string
  readonly projectKey?: string
  readonly channelId?: string
  readonly referenceCode?: string
  readonly title?: string | null
  readonly entryId?: string
  readonly bodyMarkdown?: string
  readonly pageNumber?: number
  readonly editProjectId?: string
  readonly runId?: string
  readonly outcome?: string
  readonly summary?: string
  readonly reason?: string
}

/** The signed-in member, by the identifier the product's sign-in realm gave the account. */
export const MEMBER: FakeAccount = { id: "f3c5a2f0-2f5d-4d1c-9a6e-0d6c8f5b7a21", name: "member@example.test" }
/** Another account that the member keeps on the same site. */
export const OTHER_MEMBER: FakeAccount = { id: "0b8e7d52-6a1f-4c43-8f0a-3f1d2c9b4e75", name: "other@example.test" }
/** Only the middle part says something. Nothing here checks a signature. */
export const tokenOf = ({ id, name }: FakeAccount, seconds = 300, issued = Date.now(), isAdministrator = false): string =>
  `header.${Buffer.from(JSON.stringify({ sub: id, preferred_username: name, ...(isAdministrator && { realm_access: { roles: ["platform-admin"] } }), iat: Math.floor(issued / 1000), exp: Math.floor(issued / 1000) + seconds })).toString("base64url")}.signature`
/** Nobody for a request without a token that still counts. */
const accountOf = (authorization: string): FakeAccount | undefined => {
  try {
    const { account, endsAt } = readToken(authorization.slice("Bearer ".length))
    return endsAt > Date.now() ? account : undefined
  } catch {
    return undefined
  }
}
const json = (value: unknown, status = 200): Answer => ({ status, headers: { "content-type": "application/json" }, body: JSON.stringify(value) })
const html = (body: string): Answer => ({ headers: { "content-type": "text/html; charset=utf-8" }, body: `<!doctype html><title>Product</title>${body}` })
/** A tool the way both servers describe theirs. */
const described = (name: string, fields: readonly string[], annotations?: object) => ({
  name, description: `${name} does what it says.`, ...(annotations && { annotations }),
  inputSchema: {
    type: "object",
    ...(fields.length > 0 && {
      properties: { request: { type: "object", properties: Object.fromEntries(fields.map(field => [field, { type: field === "canvasVersion" ? "integer" : "string" }])) } },
      required: ["request"],
    }),
  },
})
const GLOSSARY = { uri: "product://glossary", name: "glossary", mimeType: "text/markdown" }
const READS = { readOnlyHint: true, destructiveHint: false }
const CHANGES = { readOnlyHint: false, destructiveHint: false }
const redirect = (location: string): Answer => ({ status: 302, headers: { location } })

/** Stands in for one product: its site, its sign-in realm and its agent server. */
export class ProductRealm {
  readonly product: ProductDescriptor
  #member: Member = "signedOut"
  /** How often somebody signed in. */
  #signIns = 0
  agent: Agent = "ready"
  /** What every project of the product has scheduled. A project without one isn't listed. */
  routines: readonly FakeRoutine[] = []
  /** Which computer runs them, and when. */
  readonly runner: ProductRunner
  /** The account is one of the product's own administrators. */
  isAdministrator = false
  /** The routines that only those have. */
  adminRoutines: readonly FakeRoutine[] = []
  readonly adminRunner: ProductRunner
  /** Projects with records, beside those that have routines. */
  projects: readonly FakeProject[] = []
  /** Titles an agent changed, in order. */
  readonly changed: string[] = []
  /** Projects on one page, which is how Mentat lists them. */
  pageSize = 200
  /** Name of a tool that fails. */
  brokenTool: string | undefined
  /** Name of a tool that runs, while its answer gets lost on the way. */
  lost: string | undefined
  /** Every record of the product. An agent's change adds its own. */
  readonly records: ProductRecords
  /** What agents do on projects of the video editor. */
  readonly videos = new ProductVideos()
  /** False for an account that isn't allowed to delete. */
  mayDelete = true
  /** The account that the site works as. The site keeps several, and the member switches between them. */
  account = MEMBER
  /** Body of every page under /dashboard that isn't a record's own. */
  page = "<h1>Product page</h1>"
  /** Milliseconds until a record's own page draws the record. */
  drawDelay = 200
  /** The site goes to its own pages without loading a document, like the real ones built with Next.js. */
  ownNavigation = false
  /**
   * The site publishes the navigation contract of contracts/navigate.md and answers its events like this. Its page keeps
   * what it heard in `window.heard`, counts the pages its router went to in `window.routed`, and a test may change
   * `window.replies` while the page is open.
   */
  navigation: { readonly navigate: Reply, readonly refresh: Reply } | undefined
  /** Paths whose page sends the site's own navigation on to another path, like Fuseki's backlog. The contract never answers there. */
  redirects: Readonly<Record<string, string>> = {}
  /** Requests whose address matches get an error with a page of its own. */
  broken: RegExp | undefined
  brokenStatus = 503
  /** Seconds until a token of the site ends. */
  expiresIn = 300
  readonly calls: Call[] = []
  /** The project that the member looked at last, as the site remembers it. */
  #chosen: string | undefined

  constructor(id: string) {
    const product = PRODUCTS.find(candidate => candidate.id === id)
    if (!product) throw new Error(`Unknown product ${id}`)
    this.product = product
    this.records = new ProductRecords(id === "mentat")
    this.runner = new ProductRunner(product.label, product.origin, () => this.routines)
    this.adminRunner = new ProductRunner(product.label, product.origin, () => this.adminRoutines)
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
    const { status = 200, headers = {}, body } = await this.answer(init?.method ?? "GET", String(input), typeof init?.body === "string" ? init.body : String(init?.body ?? ""), new Headers(init?.headers).get("authorization") ?? "")
    return new Response(status === 202 || status === 204 ? null : body ?? "", { status, headers })
  }

  /**
   * The cookie in which a browser keeps the sign-in of this moment. Nothing stands there while nobody is signed in, and
   * another value for every account and every sign-in, as on the real sites.
   */
  get cookie(): string {
    return this.member === "signedOut" ? "" : `${this.account.id}.${this.#signIns}`
  }

  get member(): Member {
    return this.#member
  }

  set member(next: Member) {
    if (this.#member === "signedOut" && next !== "signedOut") this.#signIns += 1
    this.#member = next
  }

  async answer(method: string, address: string, body: string, authorization = ""): Promise<Answer> {
    const url = new URL(address)
    const { origin, identity, session, membership, toolServer } = this.product
    if (address === toolServer) return this.#mcp(method, address, body, authorization)
    const runner = this.product.runners.find(({ url }) => address.startsWith(`${url}/`))
    if (runner) return this.#runs(runner, method, address.slice(runner.url.length + 1), body, authorization)
    this.calls.push({ method, url: `${url.origin}${url.pathname}` })
    if (this.broken?.test(address)) return { ...html(`<h1>Error ${this.brokenStatus}</h1>`), status: this.brokenStatus }
    if (address === session) return json(this.member === "signedOut" ? null : { user: {}, accessToken: tokenOf(this.account, this.expiresIn, Date.now(), this.isAdministrator) })
    if (address === membership) return this.#membership()
    if (url.pathname.endsWith("/me/selection")) return json({ projectId: this.#project ?? null })
    if (url.origin === identity.origin && url.pathname.startsWith(identity.path)) return this.#identity(url)
    if (url.origin === origin) return this.#site(url)
    if (this.videos.hear(url.pathname, body)) return { status: 204 }
    if (url.origin === new URL(membership).origin) return this.#record(decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf("/") + 1)), url)
    return { status: 404 }
  }

  /** The product's own service for its routines, which takes the same token as every other. */
  #runs({ url, adminOnly }: RoutineRunnerAddress, method: string, path: string, body: string, authorization: string): Answer {
    const person = accountOf(authorization)
    this.calls.push({ method, url: `${url}/${path}`, ...(person && { account: person.id }) })
    if (!person || this.member === "signedOut") return { status: 401 }
    // Its administrators need no organisation for what only they have.
    if (adminOnly ? !this.isAdministrator : this.agent === "noOrganisation" || this.member === "noOrganisation") return { status: 403 }
    const answer = (adminOnly ? this.adminRunner : this.runner).answer(method, path, body, person)
    if (!answer) return { status: 502 }
    return answer.body === null ? { status: answer.status } : json(answer.body, answer.status)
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
  #ownPage(entity: string, part: boolean): Answer {
    const record = this.records.get(entity)
    const elsewhere = record?.project !== undefined && record.project !== this.#project
    const content = !record || record.gone || elsewhere ? "<h1>There is no such record</h1>" : record.draws ?? `<main data-entity="${entity}"><h1>${record.title}</h1><p>Own page</p></main>`
    if (part) return json({ content, delay: this.drawDelay })
    return this.#html(`<div id="app">Loading</div><script>setTimeout(() => { document.getElementById("app").innerHTML = ${JSON.stringify(content).replaceAll("<", "\\u003c")} }, ${this.drawDelay})</script>`)
  }

  /** A page of the site, which knows its own way to the next one when the site has one. */
  #html(body: string): Answer {
    const { navigation } = this
    if (!this.ownNavigation && !navigation) return html(body)
    // Draws the content of a page of the site, and resolves once it stands there.
    const draw = `const draw = async (path, moves) => {
      const { content, delay } = await (await fetch(path + (path.includes("?") ? "&" : "?") + "part=1")).json()
      const app = document.getElementById("app") ?? document.body
      if (moves) {
        history.pushState({}, "", path)
        app.innerHTML = "Loading"
      }
      await new Promise(resolve => setTimeout(resolve, moves ? delay : 0))
      app.innerHTML = content
    }`
    const router = `window.routed = 0
      window.next = { router: { push: path => { window.routed += 1; void draw(path, true) } } }`
    // Like the real sites, in the page's own world: it parses a string, checks the address and answers with a string.
    const contract = navigation && `window.heard = []
      window.replies = ${JSON.stringify(navigation)}
      const listen = (type, answer, kind, work) => document.addEventListener(type, async event => {
        const reply = window.replies[kind]
        window.heard.push({ type, kind: typeof event.detail, detail: event.detail })
        if (typeof event.detail !== "string" || event.detail.length > 4096) return
        let asked
        try { asked = JSON.parse(event.detail) } catch { return }
        const say = (ok, reason) => document.dispatchEvent(new CustomEvent(answer, { detail: JSON.stringify({ id: asked.id, ok, ...(reason && { reason }) }) }))
        if (reply === "silent") return
        if (reply === "refuses") return say(false, "unsupported-page")
        say(await work(asked).then(() => true, () => false))
      })
      listen("kyiaku:navigate", "kyiaku:navigated", "navigate", async ({ href }) => {
        const url = new URL(href)
        if (url.origin !== location.origin || url.pathname.startsWith("/api")) throw new Error("Not ours")
        const redirect = ${JSON.stringify(this.redirects)}[url.pathname]
        if (redirect === undefined) return draw(url.pathname + url.search, true)
        await draw(redirect, true)
        await new Promise(() => undefined)
      })
      listen("kyiaku:refresh", "kyiaku:refreshed", "refresh", () => draw(location.pathname + location.search, false))
      document.documentElement.setAttribute("data-kyiaku-navigation", "1")`
    return html(`${body}<script>${draw}\n${this.ownNavigation ? router : ""}\n${contract || ""}</script>`)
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
    // The site's own navigation asks for the content of a page alone.
    const part = url.searchParams.has("part")
    url.searchParams.delete("part")
    const record = focus.recordAt(url)
    // Like the real sites, which send a doubled slash on to the plain address.
    if (url.pathname.startsWith("//")) return { status: 308, headers: { location: url.pathname.replace(/^\/+/, "/") } }
    switch (url.pathname) {
      case "/login":
        // The real page also starts the sign-in from a script, with a request that isn't a read.
        return html(`<script>fetch("/api/auth/signin/keycloak", { method: "POST" }).then(() => location.replace("${identity.origin}${identity.path}auth"))</script>`)
      case "/api/auth/signin/keycloak": return json({ url: `${identity.origin}${identity.path}auth` })
      case "/onboarding": return html("<h1>Create your organisation</h1>")
      case "/": return html("<h1>Public page</h1><a id=\"signIn\" href=\"/dashboard\">Sign in</a>")
      case "/dashboard/export": return { headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=export.csv" }, body: "a,b" }
      default:
        if (this.member === "signedOut") return redirect(`${origin}/login`)
        // Its administrators have pages of their own, which need no organisation.
        if (this.member === "noOrganisation" && this.isAdministrator) return url.pathname.startsWith("/dashboard/platform") ? html("<h1>Platform</h1>") : redirect(`${origin}/dashboard/platform`)
        if (this.member === "noOrganisation") return redirect(`${origin}/onboarding`)
        // An address with a project makes it the one that the site remembers.
        this.#chosen = url.searchParams.get("project") ?? this.#chosen
        if (record) return this.#ownPage(record.entity, part)
        return part ? json({ content: this.page, delay: 0 }) : this.#html(this.page)
    }
  }

  #identity(url: URL): Answer {
    const { identity, home } = this.product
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
      default: return { status: 404 }
    }
  }

  /** Reads and changes of every kind. An agent gets all of them, as the product offers them. */
  #tools() {
    const mentat = this.product.id === "mentat"
    const project = mentat ? "projectId" : "projectKey"
    return [
      described("server_info", [], READS),
      ...mentat ? [described("list_portfolios", ["pageSize"], READS)] : [],
      ...this.product.id === "benevox" ? [described("list_channels", [], READS), described("get_channel", ["channelId"], READS)] : [],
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
      ...mentat
        ? [described("start_run", [project], CHANGES), described("end_run", ["runId", "outcome", "summary", "reason"], CHANGES), described("raise_escalation", ["runId", "title"], CHANGES)]
        : [described("start_change_set", [project], CHANGES), described("complete_change_set", [project], CHANGES)],
      ...this.mayDelete ? [described(mentat ? "delete_entry" : "delete_work_item", mentat ? [project, "entryId", "canvasVersion"] : ["referenceCode"], { readOnlyHint: false, destructiveHint: true })] : [],
      described("purge", [project]),
      described("get_access_token", [], READS),
    ]
  }

  #use(tool: string, request: ToolRequest): { value: unknown, isError: boolean } {
    if (tool === "end_run") return this.runner.endRun(request)
    if (tool === "raise_escalation") return this.runner.askPerson(request)
    const { projectId, projectKey, referenceCode, entryId, title } = request
    const key = projectId ?? projectKey ?? referenceCode?.split("-")[0]
    const project = this.projects.find(({ id }) => id === key)
    if (!project) return { value: { code: "CONFLICT", message: `There is no project '${key}' in this organisation` }, isError: true }
    if (project.forbidden) return { value: { code: "FORBIDDEN", message: `${project.records.length} records in ${project.name}` }, isError: true }
    if (!this.changes.includes(tool)) return { value: { records: project.records }, isError: false }
    const mentat = this.product.id === "mentat"
    const number = this.records.next
    const entity = (mentat ? entryId : referenceCode) ?? (mentat ? placeId(number) : `${project.id}-${number}`)
    const name = title ?? this.records.get(entity)?.title ?? ""
    this.changed.push(name)
    if (tool === "add_comment") return { value: { commentId: placeId(number), bodyMarkdown: "Said" }, isError: false }
    this.records.set(entity, { title: name })
    const value = mentat
      ? { id: entity, referenceCode: `CS-${number}`, title: name, webUrl: this.addressOf(entity), canvasVersion: number }
      : { body: { referenceCode: entity, title: name }, version: number }
    return { value, isError: false }
  }

  /** The shapes of the real servers. This one speaks an older version of the protocol, which wraps a bare list. */
  #list(tool: string, { projectId, projectKey, channelId, pageNumber = 1 }: ToolRequest): unknown {
    const projects = [...new Set(this.routines.map(({ project }) => project))]
    const page = <Item>(items: readonly Item[]) =>
      ({ items: items.slice((pageNumber - 1) * this.pageSize, pageNumber * this.pageSize), pageNumber, pageSize: this.pageSize, totalCount: items.length })
    const bare = (rows: readonly unknown[]) => ({ result: rows })
    const mentat = this.product.id === "mentat"
    switch (tool) {
      case "list_portfolios": return page([{ id: placeId(0), name: "Portfolio" }])
      case "list_channels": return bare(this.projects.map(({ id, name }) => ({ id, title: name })))
      case "get_channel": return { records: this.projects.find(({ id }) => id === channelId)?.records }
      case "list_projects":
        if (mentat) return page([...projects.map((name, index) => ({ id: placeId(index), name })), ...this.projects.map(({ id, name, closed }) => ({ id, name, status: closed ? "Killed" : "Active" }))])
        return bare([
          ...projects.map((name, index) => ({ projectId: placeId(index), key: `P${index}`, name, archivedAtUtc: null })),
          ...this.projects.map(({ id, name, closed }) => ({ projectId: placeId(0), key: id, name, archivedAtUtc: closed ? "2026-01-01T00:00:00+00:00" : null })),
        ])
      case "list_routines": {
        const project = projects.find((_name, index) => mentat ? projectId === placeId(index) : projectKey === `P${index}`)
        return bare(this.routines.flatMap(({ project: owner, ...routine }, index) =>
          owner === project ? [{ ...routine, [mentat ? "id" : "routineId"]: placeId(index), instructions: "Do it" }] : []))
      }
      default: throw new Error(`The fake ${this.product.label} has no ${tool}`)
    }
  }

  #mcp(method: string, url: string, body: string, authorization: string): Answer {
    if (method !== "POST") {
      this.calls.push({ method, url })
      return { status: 405 }
    }
    const account = accountOf(authorization)?.id
    if (account === undefined) return { status: 401 }
    if (this.agent === "noOrganisation") return { status: 403 }
    const message = JSON.parse(body) as { id?: number, method: string, params?: { name?: string, protocolVersion?: string, arguments?: { request?: ToolRequest } } }
    const tool = message.method === "tools/call" ? message.params?.name : undefined
    this.calls.push({ method, url, account, ...(tool !== undefined && { tool }) })
    if (message.id === undefined) return { status: 202 }
    const answer = (result: unknown) => json({ jsonrpc: "2.0", id: message.id, result })
    const refuse = (code: number, text: string) => json({ jsonrpc: "2.0", id: message.id, error: { code, message: text } })
    const content = (value: unknown, isError = false) => answer({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError })
    if (message.method === "initialize") {
      return answer({
        protocolVersion: message.params?.protocolVersion, capabilities: { logging: {}, tools: {}, resources: {} },
        serverInfo: { name: "Product", version: "1" }, instructions: `The own words of ${this.product.label}.`,
      })
    }
    if (message.method === "tools/list") return answer({ tools: this.agent === "noPermission" ? [] : this.#tools() })
    if ((this.agent === "forbidden" && tool !== undefined) || (this.agent === "noPermission" && tool !== undefined && tool !== "server_info")) return refuse(-32600, "Access forbidden: This tool requires authorization.")
    if (tool === "server_info") {
      return content({ name: "Product", endpoint: "/mcp", tools: this.agent === "noPermission" ? [] : ["server_info", "list_projects", "list_portfolios", "list_routines"] })
    }
    if (tool !== undefined && tool === this.brokenTool) return content({ code: "UPSTREAM_UNAVAILABLE" }, true)
    const video = tool === undefined ? undefined : this.videos.use(tool, message.params?.arguments?.request ?? {})
    if (video !== undefined) return content(video)
    const record = tool === undefined ? undefined : this.records.use(tool, message.params?.arguments?.request ?? {})
    if (record) return tool === this.lost ? { status: 502 } : content(record.value, record.isError)
    if (tool === "end_run" || tool === "raise_escalation" || tool === "list_work_items" || tool === "get_work_item" || (tool !== undefined && this.changes.includes(tool))) {
      const { value, isError } = this.#use(tool, message.params?.arguments?.request ?? {})
      if (tool === this.lost) return { status: 502 }
      return content(value, isError)
    }
    // The id alone decides, whatever else the request says.
    if (tool === "get_insight" || tool === "get_history") return content({ records: ["A record of another project"] })
    if (tool !== undefined) return content(this.#list(tool, message.params?.arguments?.request ?? {}))
    if (message.method === "resources/list") return answer({ resources: [GLOSSARY] })
    if (message.method === "resources/read") return answer({ contents: [{ ...GLOSSARY, text: "One meaning each." }] })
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
        const isPrimed = request.headers["x-prime"] !== undefined
        const { status = 200, headers = {}, body: text }: Answer = isPrimed ? { status: 204 } : await this.#answer(request.method ?? "GET", address, body, request.headers.authorization)
        const signedIn = this.#cookieOf(address, isPrimed)
        const wait = this.#held?.match.test(address) ? this.#held.released
          : this.slow?.match.test(address) ? new Promise(resolve => setTimeout(resolve, this.slow?.milliseconds)) : undefined
        if (wait) {
          this.pending.push(address)
          await wait
          this.pending.splice(this.pending.indexOf(address), 1)
        }
        response.writeHead(status, { ...headers, ...(signedIn !== undefined && { "x-signed-in": signedIn }) }).end(text)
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

  async #answer(method: string, address: string, body: string, authorization: string | undefined): Promise<Answer> {
    return realmOf(this.#realms, address)?.answer(method, address, body, authorization) ?? { status: 404 }
  }

  /** The sign-in that the browser keeps after a page of a site, unless the page leaves it alone. A public page only ends one. */
  #cookieOf(address: string, isPrimed: boolean): string | undefined {
    const realm = realmOf(this.#realms, address)
    if (!realm || (!isPrimed && !address.startsWith(`${realm.product.origin}/dashboard`) && realm.cookie !== "")) return undefined
    return address.startsWith(`${realm.product.origin}/`) && address !== realm.product.session ? realm.cookie : undefined
  }
}

/** The product that an address belongs to, whether it is its site, its sign-in realm, its services or its agent server. */
export function realmOf(realms: readonly ProductRealm[], address: string): ProductRealm | undefined {
  return realms.find(({ product: { origin, identity, membership, toolServer } }) =>
    [origin, `${identity.origin}${identity.path}`, new URL(membership).origin, toolServer].some(prefix => address.startsWith(prefix)))
}

/** The body of a request. */
export async function read(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString("utf8")
}
