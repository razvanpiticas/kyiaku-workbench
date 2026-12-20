import type { Failure, Result, SourceRequest, SourceSearch } from "@workbench/contracts"

import type { AccountNews } from "./account-news.ts"
import type { SignedIn } from "./product-tools.ts"

export interface SourceProject {
  /** What the product's requests name the project by. */
  readonly id: string
  readonly name: string
  /** Set when nobody works in it any more. */
  readonly closed?: true
}

export interface SourceAnswer {
  /** The product understood the call and said no, for example because a record is missing. */
  readonly refused: boolean
  readonly answer: unknown
}

type Request = Readonly<Record<string, unknown>>

/** A product as one account sees it. The account stays the same for as long as this is used. */
export interface OpenSource {
  projects(): Promise<readonly SourceProject[]>
  /** True for a tool that changes nothing. Ask before the two below, which know only the tools of an account that was asked about. */
  reads(tool: string): Promise<boolean>
  /** The id of the project that a call is about, when its arguments say so in a way the tool reads. */
  projectOf(tool: string, args: Request): string | undefined
  /** Puts the project into a request, if the tool takes one. */
  argumentsFor(tool: string, project: SourceProject, request: Request): Request
  read(tool: string, args: Request): Promise<SourceAnswer>
}

/** One product, used as the account that is signed in on its site. */
export interface ProductSource {
  readonly label: string
  /** Also names the account that it worked as. */
  visit<T>(signal: AbortSignal, work: (source: OpenSource) => Promise<T>): Promise<Result<{ readonly account: SignedIn, readonly value: T }>>
}

/** Where an answer comes from. Every answer carries it, so two projects with the same records stay apart. */
interface Origin {
  readonly product: string
  /** Set when the member switched the account since the session's agent heard from this product last. */
  readonly notice?: string
  /** Missing when the answer isn't about a single project. */
  readonly project?: string
}

export type SourceResult = Origin & (
  | { readonly outcome: "answered" | "refused", readonly answer: unknown }
  | { readonly outcome: "denied" | "signedOut" | "missing" | "failed", readonly reason: string }
  | { readonly outcome: "ambiguous", readonly reason: string, readonly choices: readonly SourceProject[] }
)

export interface SourceListing {
  readonly product: string
  /** Set when the member switched the account since the session's agent heard from this product last. */
  readonly notice?: string
  readonly outcome: "ready" | "denied" | "signedOut" | "failed"
  readonly reason?: string
  readonly projects?: readonly SourceProject[]
  /** Says how many projects aren't in the list, and why. */
  readonly leftOut?: string
}

/** The most projects one product answers at once. An agent can't read an answer of thousands. */
export const MAX_PROJECTS = 50

export const ACCESS_DENIED = "Access denied"

/** Reads several products for a session's agent, and names the product and project of every answer. */
export class Compare {
  readonly #sources: readonly ProductSource[]
  readonly #news: Pick<AccountNews, "of">

  constructor(sources: readonly ProductSource[], news: Pick<AccountNews, "of">) {
    this.#sources = sources
    this.#news = news
  }

  /** The active projects that each product shows the member, and why one gives nothing. */
  list({ search }: SourceSearch, signal: AbortSignal): Promise<SourceListing[]> {
    return Promise.all(this.#sources.map(async source => {
      const projects = await source.visit(signal, open => open.projects())
      if (!projects.ok) return { product: source.label, ...refusal(projects.error) }
      const { account, value } = projects.value
      return { product: source.label, ...this.#notice(source, account), outcome: "ready" as const, ...shortList(value, search) }
    }))
  }

  /** Reads every source on its own, so one that says no leaves the others' answers alone. */
  read(requests: readonly SourceRequest[], signal: AbortSignal): Promise<SourceResult[]> {
    return Promise.all(requests.map(async request => {
      const source = this.#sources.find(candidate => same(candidate.label, request.product))
      if (!source) return { product: request.product, project: request.project, outcome: "missing", reason: `No product is called ${request.product}.` }
      const result = await source.visit(signal, open => readOne(source.label, open, request))
      if (!result.ok) return { product: source.label, project: request.project, ...refusal(result.error) }
      return { ...this.#notice(source, result.value.account), ...result.value.value }
    }))
  }

  #notice({ label }: ProductSource, account: SignedIn): { notice?: string } {
    const notice = this.#news.of(label, account)
    return notice === undefined ? {} : { notice }
  }
}

async function readOne(label: string, source: OpenSource, { project, tool, request }: SourceRequest): Promise<SourceResult> {
  const projects = await source.projects()
  const exact = projects.filter(({ id }) => same(id, project))
  const matches = exact.length > 0 ? exact : projects.filter(candidate => same(candidate.name, project))
  const [match] = matches
  if (!match) return { product: label, project, outcome: "missing", reason: `${label} shows this account no project called ${project}.` }
  if (matches.length > 1) {
    return { product: label, project, outcome: "ambiguous", reason: "Several projects have this name. Ask the member which one, then use its id.", choices: matches }
  }
  const origin = { product: label, project: match.name }
  if (!await source.reads(tool)) return { ...origin, outcome: "failed", reason: `${label} has no read-only tool called ${tool}.` }
  const args = source.argumentsFor(tool, match, request)
  const about = source.projectOf(tool, args)
  // Nobody could tell whether the answer belongs to the project it would carry the name of.
  if (about === undefined) {
    return { ...origin, outcome: "failed", reason: `${tool} doesn't keep to one project, so its answer can't be put under one. Call it on its own instead.` }
  }
  // The answer would carry the name of a project it isn't about.
  if (!same(about, match.id)) return { ...origin, outcome: "failed", reason: "The request names another project than the source does." }
  const { refused, answer } = await source.read(tool, args)
  return { ...origin, outcome: refused ? "refused" : "answered", answer }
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

/** Only a product's own refusal is called denied. */
function refusal({ code, reason, recovery }: Failure) {
  if (code === "denied") return { outcome: "denied" as const, reason: ACCESS_DENIED }
  return { outcome: recovery === "signIn" ? "signedOut" as const : "failed" as const, reason }
}

function same(one: string, other: string): boolean {
  return one.toLowerCase() === other.toLowerCase()
}
