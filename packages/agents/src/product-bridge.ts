import type { ProductServer } from "./host.ts"

/** A tool server that is a program on this computer. */
export interface LocalServer {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

/** A tool server in the member's profile that leads to a product. */
export interface ProductConnection<Server> {
  /** The product's id. */
  readonly product: string
  readonly name: string
  readonly server: Server
}

/** The product at an address, compared by exact origin. */
export function productAt(url: string, products: readonly ProductServer[]): string | undefined {
  return URL.canParse(url) ? products.find(({ origin }) => new URL(url).origin === origin)?.id : undefined
}

/**
 * The product that a local program is told to reach, such as `npx mcp-remote https://…`. An address that only a script of
 * its own knows can't be seen from here.
 */
export function productBehind({ command, args, env }: LocalServer, products: readonly ProductServer[]): string | undefined {
  const told = [command, ...args, ...Object.values(env)]
  return products.find(({ origin }) => {
    const host = new URL(origin).host.replaceAll(".", "\\.")
    // Neither a part of a longer name nor its beginning is the same host.
    const named = new RegExp(`(?<![\\w.-])${host}(?!\\.?[\\w-])`, "i")
    return told.some(text => named.test(text))
  })?.id
}

/** The name of a product's tool server in a session when no connection in the profile had one to take over. */
export function freeName(product: string, taken: ReadonlySet<string>): string {
  return taken.has(product) ? `workbench_${product}` : product
}
