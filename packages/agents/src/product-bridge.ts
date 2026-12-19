/** A tool server that is a program on this computer. */
export interface LocalServer {
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

/**
 * True for a local program that is told to reach one of these servers, such as `npx mcp-remote https://…`. An address
 * that only a script of its own knows can't be seen from here.
 */
export function reachesServer({ command, args, env }: LocalServer, origins: readonly string[]): boolean {
  const told = [command, ...args, ...Object.values(env)]
  return origins.some(origin => {
    const host = new URL(origin).host.replaceAll(".", "\\.")
    // Neither a part of a longer name nor its beginning is the same host.
    const named = new RegExp(`(?<![\\w.-])${host}(?!\\.?[\\w-])`, "i")
    return told.some(text => named.test(text))
  })
}
