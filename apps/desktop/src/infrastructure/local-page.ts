import { readFile } from "node:fs/promises"
import { extname, join, normalize, sep } from "node:path"

import { protocol } from "electron"

export const SCHEME = "app"
export const LOCAL_ORIGIN = `${SCHEME}://workbench`

const CONTENT_TYPE: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
}

// The terminal writes its colors into a style element. Styles can't send anything anywhere, because only local files load.
export const POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; "
  + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/** Call before the app is ready. */
export function registerLocalScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }])
}

/** Serves only the packaged renderer files to the trusted window. */
export function serveLocalPage(folder: string): void {
  protocol.handle(SCHEME, async request => {
    const url = new URL(request.url)
    const file = normalize(join(folder, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname)))
    const type = CONTENT_TYPE[extname(file)]
    if (url.origin !== LOCAL_ORIGIN && url.host !== "workbench") return new Response(null, { status: 404 })
    if (!file.startsWith(folder + sep) || type === undefined) return new Response(null, { status: 404 })
    return new Response(await readFile(file), {
      headers: { "content-type": type, "content-security-policy": POLICY, "x-content-type-options": "nosniff" },
    })
  })
}
