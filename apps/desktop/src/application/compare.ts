import type { Failure, Result, SourceRequest, SourceSearch } from "@workbench/contracts"

import type { SavedChange } from "./reveal-change.ts"

export interface SourceProject {
  /** What the product's requests name the project by. */
  readonly id: string
  readonly name: string
  /** Set when nobody works in it any more. */
  readonly closed?: true
}

export interface SourceTool {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  /** False for a tool that changes something. */
  readonly reads: boolean
  /** Set for a tool that deletes, which waits for the member. */
  readonly deletes?: true
}

export interface SourceAnswer {
  /** The product understood the call and said no, for example because a record is missing. */
  readonly refused: boolean
  readonly answer: unknown
  /** Present after a change that the product confirmed. */
  readonly saved?: Omit<SavedChange, "project">
}

/** One product, used with the access of the session's own agent. */
export interface ProductSource {
  readonly product: string
  readonly label: string
  /** The tools an agent may use. The one that deletes asks the member first. */
  tools(signal: AbortSignal): Promise<Result<readonly SourceTool[]>>
  projects(signal: AbortSignal): Promise<Result<readonly SourceProject[]>>
  /** Nothing comes back for a project that this account doesn't see. */
  projectName(id: string, signal: AbortSignal): Promise<string | undefined>
  /** The id of the project that a call is about, when its arguments say so in a way the tool reads. */
  projectOf(tool: string, args: Readonly<Record<string, unknown>>): string | undefined
  /** Puts the project into a request, if the tool takes one. */
  argumentsFor(tool: SourceTool, project: SourceProject, request: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>>
  call(tool: string, args: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<Result<SourceAnswer>>
}

/** Where an answer comes from. Every answer carries it, so two projects with the same records stay apart. */
interface Origin {
  readonly product: string
  /** Missing when the answer isn't about a single project. */
  readonly project?: string
}

export type SourceResult = Origin & (
  /** `webUrl` is the own page of the record that was changed. */
  | { readonly outcome: "answered" | "refused", readonly answer: unknown, readonly webUrl?: string }
  | { readonly outcome: "denied" | "notConnected" | "missing" | "failed", readonly reason: string }
  | { readonly outcome: "ambiguous", readonly reason: string, readonly choices: readonly SourceProject[] }
)

export interface SourceListing {
  readonly product: string
  readonly outcome: "ready" | "denied" | "notConnected" | "failed"
  readonly reason?: string
  readonly projects?: readonly SourceProject[]
  /** Says how many projects aren't in the list, and why. */
  readonly leftOut?: string
}

/** A tool as the session offers it. Its name starts with the product. */
export interface OfferedTool extends SourceTool {
  readonly label: string
}

/** The most projects one product answers at once. An agent can't read an answer of thousands. */
export const MAX_PROJECTS = 50

export const ACCESS_DENIED = "Access denied"

/** Reads the products a session's agent has access to, and names the product and project of every answer. */
export class Compare {
  readonly #sources: readonly ProductSource[]
  readonly #onSaved: (change: SavedChange) => void

  /** `onSaved` hears of every change of a record that its product confirmed, once. */
  constructor(sources: readonly ProductSource[], onSaved: (change: SavedChange) => void) {
    this.#sources = sources
    this.#onSaved = onSaved
  }

  /** The tools of every product that answers. A product without access, or out of reach, hides none of the others. */
  async tools(signal: AbortSignal): Promise<OfferedTool[]> {
    const offers = await Promise.all(this.#sources.map(async source => {
      const tools = await source.tools(signal)
      return tools.ok ? tools.value.map(tool => ({ ...tool, name: offeredName(source, tool.name), label: source.label })) : []
    }))
    return offers.flat()
  }

  /** The active projects that each product gives this agent, and why one gives nothing. */
  list({ search }: SourceSearch, signal: AbortSignal): Promise<SourceListing[]> {
    return Promise.all(this.#sources.map(async source => {
      const projects = await source.projects(signal)
      if (projects.ok) return { product: source.label, outcome: "ready" as const, ...shortList(projects.value, search) }
      return { product: source.label, ...refusal(projects.error) }
    }))
  }

  /** True for the name of a product's tool, offered or not. */
  has(tool: string): boolean {
    return this.#sourceOf(tool) !== undefined
  }

  /** Calls one tool of one product. */
  async call(tool: string, args: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<SourceResult> {
    const source = this.#sourceOf(tool)
    if (!source) throw new Error(`No product offers ${tool}`)
    const name = tool.slice(prefixOf(source).length)
    const result = await source.call(name, args, signal)
    const id = source.projectOf(name, args)
    // A project nobody can name keeps the id it was asked for by.
    const project = id === undefined ? undefined : await source.projectName(id, signal) ?? id
    const saved = result.ok ? result.value.saved : undefined
    if (saved) this.#onSaved({ ...saved, ...(project !== undefined && { project }) })
    return {
      product: source.label, ...(project !== undefined && { project }), ...outcomeOf(result), ...(saved && { webUrl: saved.webUrl }),
    }
  }

  /** Reads every source on its own, so one that says no leaves the others' answers alone. */
  read(requests: readonly SourceRequest[], signal: AbortSignal): Promise<SourceResult[]> {
    return Promise.all(requests.map(request => this.#readOne(request, signal)))
  }

  async #readOne({ product, project, tool: name, request }: SourceRequest, signal: AbortSignal): Promise<SourceResult> {
    const source = this.#sources.find(candidate => same(candidate.label, product))
    if (!source) return { product, project, outcome: "missing", reason: `No connected product is called ${product}.` }
    const asked = { product: source.label, project }
    const projects = await source.projects(signal)
    if (!projects.ok) return { ...asked, ...refusal(projects.error) }
    const exact = projects.value.filter(({ id }) => same(id, project))
    const matches = exact.length > 0 ? exact : projects.value.filter(candidate => same(candidate.name, project))
    const [match] = matches
    if (!match) return { ...asked, outcome: "missing", reason: `${source.label} shows this account no project called ${project}.` }
    if (matches.length > 1) {
      return { ...asked, outcome: "ambiguous", reason: "Several projects have this name. Ask the member which one, then use its id.", choices: matches }
    }
    const origin = { product: source.label, project: match.name }
    const tools = await source.tools(signal)
    if (!tools.ok) return { ...origin, ...refusal(tools.error) }
    const tool = tools.value.find(candidate => name === offeredName(source, candidate.name) && candidate.reads)
    if (!tool) return { ...origin, outcome: "failed", reason: `${source.label} has no read-only tool called ${name}.` }
    const args = source.argumentsFor(tool, match, request)
    const about = source.projectOf(tool.name, args)
    // Nobody could tell whether the answer belongs to the project it would carry the name of.
    if (about === undefined) {
      return { ...origin, outcome: "failed", reason: `${name} doesn't keep to one project, so its answer can't be put under one. Call it on its own instead.` }
    }
    // The answer would carry the name of a project it isn't about.
    if (!same(about, match.id)) {
      return { ...origin, outcome: "failed", reason: "The request names another project than the source does." }
    }
    return { ...origin, ...outcomeOf(await source.call(tool.name, args, signal)) }
  }

  #sourceOf(tool: string): ProductSource | undefined {
    return this.#sources.find(source => tool.startsWith(prefixOf(source)))
  }
}

/** The first active projects whose name and id hold every word, an exact match before the others. */
function shortList(projects: readonly SourceProject[], search: string | undefined): Pick<SourceListing, "projects" | "leftOut"> {
  const words = search?.toLowerCase().split(/\s+/) ?? []
  const found = projects.filter(({ id, name }) => {
    const text = `${name} ${id}`.toLowerCase()
    return words.every(word => text.includes(word))
  })
  const active = found.filter(({ closed }) => !closed)
  const isExact = ({ id, name }: SourceProject) => search !== undefined && (same(id, search) || same(name, search))
  const listed = [...active.filter(isExact), ...active.filter(project => !isExact(project))].slice(0, MAX_PROJECTS)
  const [more, closed] = [active.length - listed.length, found.length - active.length]
  const count = (number: number, kind: string) => {
    const match = search === undefined ? "" : number === 1 ? " matches" : " match"
    return `${number} ${kind} ${number === 1 ? "project" : "projects"}${match}.`
  }
  const leftOut = [
    ...more > 0 ? [count(more, "more active"), search === undefined ? "Name one with search." : "Search for more of the name."] : [],
    ...closed > 0 ? [count(closed, "closed")] : [],
  ].join(" ")
  return { projects: listed, ...(leftOut && { leftOut }) }
}

function prefixOf({ product }: ProductSource): string {
  return `${product}_`
}

function offeredName(source: ProductSource, tool: string): string {
  return `${prefixOf(source)}${tool}`
}

function outcomeOf(result: Result<SourceAnswer>) {
  if (!result.ok) return refusal(result.error)
  const { refused, answer } = result.value
  return { outcome: refused ? "refused" as const : "answered" as const, answer }
}

/** Only a product's own refusal is called denied. An agent that was never connected hears what the member can do. */
function refusal({ code, reason, recovery }: Failure) {
  if (code === "denied") return { outcome: "denied" as const, reason: ACCESS_DENIED }
  return { outcome: recovery === "connect" ? "notConnected" as const : "failed" as const, reason }
}

function same(one: string, other: string): boolean {
  return one.toLowerCase() === other.toLowerCase()
}
