import { protocol } from "electron"

import { LOCAL_ORIGIN, POLICY, SCHEME } from "./local-page.ts"

/**
 * Only in a program built by `pnpm dev`: the window's page comes from the renderer's development server, which changes it
 * as soon as a file is saved. The page keeps its own origin, so everything that trusts that origin works as in a release.
 * The page may run the development server's own inline start and talk to it for the changes.
 */
export function serveDevPage(server: string): void {
  const base = new URL(server)
  if (base.hostname !== "127.0.0.1" && base.hostname !== "localhost") throw new Error(`The development server ${server} isn't on this computer`)
  const changes = `ws://${base.host}`
  const policy = POLICY.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'") + `; connect-src 'self' ${changes}`
  protocol.handle(SCHEME, async request => {
    const url = new URL(request.url)
    if (url.origin !== LOCAL_ORIGIN && url.host !== "workbench") return new Response(null, { status: 404 })
    const answer = await fetch(new URL(`${url.pathname}${url.search}`, base), { headers: { accept: request.headers.get("accept") ?? "*/*" } })
    const headers = new Headers({ "content-security-policy": policy, "x-content-type-options": "nosniff", "cache-control": "no-store" })
    const type = answer.headers.get("content-type")
    if (type !== null) headers.set("content-type", type)
    return new Response(answer.body, { status: answer.status, headers })
  })
}
