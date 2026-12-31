import { readFileSync } from "node:fs"
import { freemem, totalmem } from "node:os"
import { extname } from "node:path"

import { app } from "electron"

import type { WhyEnded } from "../../application/editor/program-pages.ts"
import type { ScenePaths } from "../../application/editor/scene-files.ts"
import type { SceneHost, SceneWindow } from "../../application/editor/scene-windows.ts"
import { ClosedSessions } from "./closed-window.ts"
import { stream, typeOf } from "./media-address.ts"
import { inspectScene } from "./scene-place.ts"

export const SCENE_SCHEME = "kyiaku-scene"
export function hasGraphicsChip(): boolean {
  return /^enabled(?:_|$)/.test(String(app.getGPUFeatureStatus().gpu_compositing))
}
const PICTURES_A_SECOND = 1_000
const BYTES_IN_KB = 1024
const PAGE = "text/html; charset=utf-8"
const CODE_TYPES = new Map([
  [".html", PAGE], [".htm", PAGE], [".css", "text/css; charset=utf-8"],
  [".glsl", "text/plain; charset=utf-8"], [".txt", "text/plain; charset=utf-8"],
])
/** The document runs inline scripts and draws with local images, workers, fonts and WASM. The network is also refused by the session itself. */
const POLICY = [
  "default-src 'none'", "object-src 'none'", "form-action 'none'", "base-uri 'self'", "frame-src 'self' about:",
  "script-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'", "style-src 'self' 'unsafe-inline' data: blob:",
  ...["connect", "worker", "img", "media", "font"].map(what => what + "-src 'self' data: blob:"),
].join("; ")

/** An address exists exactly while this one window is open. The disk path is supplied by its map alone. */
export class SceneScreens implements SceneHost {
  readonly #sessions: ClosedSessions

  constructor(folder: string) {
    this.#sessions = new ClosedSessions(folder, SCENE_SCHEME, PICTURES_A_SECOND)
  }

  async open(document: string, paths: ScenePaths, ended: (why: WhyEnded) => void, signal: AbortSignal): Promise<SceneWindow> {
    const { contents, close, port, root } = await this.#sessions.open(
      request => respond(request, document, paths), () => ended("Crashed"), signal,
    )
    try {
      return { close, port, process: contents.getOSProcessId(), where: await inspectScene(contents, root, paths) }
    } catch (error) {
      close()
      throw error
    }
  }

  room(): { totalBytes: number, freeBytes: number } {
    return { totalBytes: totalmem(), freeBytes: available() }
  }

  held(): ReadonlyMap<number, number> {
    return new Map(app.getAppMetrics().map(({ pid, memory }) => [pid, memory.workingSetSize * BYTES_IN_KB]))
  }
}

/** Linux keeps otherwise free memory full of things from disk that it can let go of at once. */
function available(): number {
  if (process.platform !== "linux") return freemem()
  try {
    const kb = /^MemAvailable:\s+(\d+)\s+kB/m.exec(readFileSync("/proc/meminfo", "utf8"))?.[1]
    if (kb) return Number(kb) * BYTES_IN_KB
  } catch {
    // Some installations expose no /proc. The system's lower figure is still safe.
  }
  return freemem()
}

async function respond(request: Request, document: string, paths: ScenePaths): Promise<Response> {
  const absent = () => new Response(null, { status: 404 })
  const { pathname } = new URL(request.url)
  if (pathname === "/") {
    if (request.method !== "GET") return absent()
    return new Response(document, { headers: { "content-type": PAGE, "content-security-policy": POLICY, "cache-control": "no-store" } })
  }
  try {
    const name = decodeURIComponent(pathname.slice(1))
    const path = paths.request(name)
    if (!path || request.method !== "GET") return absent()
    const response = await stream(path, CODE_TYPES.get(extname(name).toLowerCase()) ?? typeOf(name), request)
    response.headers.set("x-content-type-options", "nosniff")
    response.headers.set("content-security-policy", POLICY)
    return response
  } catch {
    // A name that can't be decoded or a file that disappeared is absent. A filesystem error could give away its path.
    return absent()
  }
}
