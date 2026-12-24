import { MEDIA_SCHEME } from "@workbench/contracts"
import { protocol } from "electron"

import { SCHEME } from "./local-page.ts"

/** Names every address of Workbench's own to Chromium. Electron allows it once, before the app is ready. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true } },
    // Read by a page of another origin: with fetch, as a stream, and where the page itself has a policy.
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  ])
}
