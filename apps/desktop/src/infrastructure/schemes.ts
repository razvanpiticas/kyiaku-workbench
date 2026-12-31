import { MEDIA_SCHEME } from "@workbench/contracts"
import { protocol } from "electron"

import { PROGRAM_SCHEME } from "./editor/closed-window.ts"
import { SCENE_SCHEME } from "./editor/scene-window.ts"
import { SCHEME } from "./local-page.ts"

/** Names every address of Workbench's own to Chromium. Electron allows it once, before the app is ready. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true } },
    // Read by a page of another origin: with fetch, as a stream, and where the page itself has a policy.
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
    // No page reads it: each address is the document of one hidden window.
    { scheme: PROGRAM_SCHEME, privileges: { standard: true, secure: true } },
    { scheme: SCENE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  ])
}
