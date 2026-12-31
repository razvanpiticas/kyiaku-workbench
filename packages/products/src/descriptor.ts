import type { RecordFocus } from "./focus.ts"
import type { MemberOnlyAddresses } from "./member-only.ts"
import type { ProductReads } from "./reads.ts"

/** One service of a product that has routines. Every one speaks the contract in `routine-runner.ts`. */
export interface RoutineRunnerAddress {
  /** Names the source of its routines on this computer. */
  readonly id: string
  readonly url: string
  /** Only the product's own administrators have it. For everybody else it doesn't exist, and nothing of it is shown. */
  readonly adminOnly?: true
}

/** How the product's plugin names what it adds for a routine to this computer's own scheduler. */
export interface PluginEntryNames {
  /** Stands at the end of a crontab line, with a colon and the routine's id after it. */
  readonly marker: string
  /** Begins the name of every task, with a space and the routine's id after it. */
  readonly task: string
  /** Folder in the member's local application data that holds the scripts of the tasks. */
  readonly folder: string
}

/** What Workbench needs of the product that edits videos. */
export interface VideoEditing {
  /** Answers whether the organisation has an active plan or trial, for the member's own token. */
  readonly writeAccess: string
  /** Where the member sees the plans. */
  readonly plans: string
  /** The own page of one project. */
  readonly projectPage: (projectId: string) => string
  /** Whether a page of the site is one of those. It keeps the member's work when the sign-in ends, and offers the sign-in itself. */
  readonly isProjectPage: (page: URL) => boolean
}

/** What Workbench knows about one product site. */
export interface ProductDescriptor {
  readonly id: string
  readonly label: string
  /** The only origin whose pages belong to the product. */
  readonly origin: string
  /** Page that sends a signed-out member to the product's own sign-in and returns afterwards. */
  readonly home: string
  /** Public page for everybody, where a member signs in. */
  readonly landing: string
  readonly identity: { readonly origin: string, readonly path: string }
  /** Tells who is signed in. The answer holds an access token, so it never leaves the host. */
  readonly session: string
  /** The accounts that the site keeps signed in beside the one it works as, each in a numbered place under this address. */
  readonly accounts: string
  /** Tells whether the account still belongs to an organisation, even before its token is renewed. */
  readonly membership: string
  /** Address of the product's own tool server. An agent may have another connection to it in its profile. */
  readonly toolServer: string
  /** Where the product answers which routines there are and which computer runs them. */
  readonly runners: readonly RoutineRunnerAddress[]
  /** What its routines belong to, in the word that its own pages use. */
  readonly routinesPer: "project" | "channel"
  readonly pluginEntry: PluginEntryNames
  /** What Workbench reads there itself. */
  readonly reads: ProductReads
  /** What an agent can't do on this site, beside what it can't do on any. */
  readonly memberOnly: MemberOnlyAddresses
  /** How a record of the product is addressed and found on its pages. */
  readonly focus: RecordFocus
  /** Its own pages edit videos with the files of this computer, over the link in `editor.ts` of the contracts. */
  readonly videos?: VideoEditing
  /** Its own pages may fill the screen, for a video. */
  readonly fullscreen?: true
}

/** What a page of the site says about the member. Nothing is said by a page that only passes the member on. */
export type Landing = "content" | "public" | "signIn" | "noAccess" | "passing"

/** Every product site uses the same routes for these, and sends the member to the one that applies. */
const ROUTE = {
  content: "/dashboard",
  login: "/login",
  onboarding: "/onboarding",
  unauthorized: "/unauthorized",
} as const

/** True for the product's own pages and its own sign-in realm, compared by exact origin. */
export function mayOpen(product: ProductDescriptor, address: string): boolean {
  if (!URL.canParse(address)) return false
  const url = new URL(address)
  if (url.username || url.password) return false
  return url.origin === product.origin || isSignIn(product, url)
}

/** True for a page of the product's own sign-in realm. */
export function isSignIn({ identity }: ProductDescriptor, url: URL): boolean {
  return url.origin === identity.origin && url.pathname.startsWith(identity.path)
}

/**
 * Outside providers on the sign-in pages, by their name in the address. They don't allow a sign-in inside another
 * program. Going there and being refused would also end the sign-in that is on screen.
 */
const PROVIDER_LABEL: Readonly<Partial<Record<string, string>>> = { google: "Google", github: "GitHub" }

/** Names the outside provider whose sign-in this address starts. */
export function providerOf(product: ProductDescriptor, address: string): string | undefined {
  if (!URL.canParse(address)) return undefined
  const url = new URL(address)
  if (!isSignIn(product, url)) return undefined
  const [area, provider] = url.pathname.slice(product.identity.path.length).split("/")
  return area === "broker" && provider !== undefined ? PROVIDER_LABEL[provider] : undefined
}

/** Reads the product's answer to "may this member in" from the page it opened. */
export function landingOf(product: ProductDescriptor, url: URL): Landing {
  if (isSignIn(product, url)) return "signIn"
  if (isUnder(url, ROUTE.content)) return "content"
  if (isUnder(url, ROUTE.login)) return "passing"
  if (isUnder(url, ROUTE.onboarding) || isUnder(url, ROUTE.unauthorized)) return "noAccess"
  return "public"
}

function isUnder({ pathname }: URL, route: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`)
}
