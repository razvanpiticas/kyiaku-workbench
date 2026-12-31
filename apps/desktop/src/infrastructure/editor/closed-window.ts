import { randomUUID } from "node:crypto"
import { join } from "node:path"

import { PROGRAM_CHANNEL, PROGRAM_SWITCH } from "@workbench/contracts/editor-wire"
import { app, BrowserWindow, MessageChannelMain, type Session, type WebContents } from "electron"

import type { ClosedWindow, ClosedWindows, WhyEnded } from "../../application/editor/program-pages.ts"
import { ownSession } from "../own-session.ts"
import { safeCause } from "../safe-cause.ts"

/** Its addresses answer with the document of a window and with nothing else. WebGPU is only there on a page that counts as secure. */
export const PROGRAM_SCHEME = "kyiaku-program"

/** Nobody sees it. What its page draws has a size of its own. */
const SIDE = 64
/** It draws a picture as soon as one is asked for, and doesn't wait for a screen. */
const PICTURES_A_SECOND = 240
const WATCH_EVERY_MS = 2_000
const MOST_MEMORY_KB = 2_000_000
/** Nobody listens there. Without its usual exception it counts for the addresses of this computer too, which WebRTC would reach otherwise. */
const NO_NET = { proxyRules: "http://127.0.0.1:9", proxyBypassRules: "<-loopback>" }

/** A place for one window, with browser storage in memory alone. Electron never lets go of a session, so the next window takes it over, under an address of its own. */
type Reply = (request: Request) => Response | Promise<Response>

interface Place {
  readonly session: Session
  root: string
  reply?: Reply
  isTaken: boolean
}

interface Open {
  readonly contents: WebContents
  readonly end: (why: WhyEnded) => void
}

/** Windows for code that somebody wrote for a look: hidden, each a process of its own in Chromium's sandbox, without net, links, storage that lasts or rights. */
export class ProgramWindows implements ClosedWindows {
  readonly #sessions: ClosedSessions
  readonly #open = new Set<Open>()
  #watch: NodeJS.Timeout | undefined

  /** @param folder Where the built preload of the pages that edit videos lies. */
  constructor(folder: string) {
    this.#sessions = new ClosedSessions(folder, PROGRAM_SCHEME, PICTURES_A_SECOND)
  }

  async open(document: string, ended: (why: WhyEnded) => void): Promise<ClosedWindow> {
    const state: { open?: Open } = {}
    const closed = await this.#sessions.open(() => new Response(document, { headers: { "content-type": "text/html; charset=utf-8" } }), () => {
      if (state.open) state.open.end("Crashed")
      else ended("Crashed")
    })
    const close = () => {
      if (!this.#open.delete(open)) return
      if (this.#open.size === 0) clearInterval(this.#watch)
      closed.close()
    }
    const open: Open = { contents: closed.contents, end: why => {
      if (!this.#open.has(open)) return
      close()
      ended(why)
    } }
    state.open = open
    if (this.#open.size === 0) this.#watch = setInterval(() => this.#look(), WATCH_EVERY_MS)
    this.#open.add(open)
    return { port: closed.port, close }
  }

  /** One that takes too much memory would take it from everything else on this computer. */
  #look(): void {
    const taken = new Map(app.getAppMetrics().map(({ pid, memory }) => [pid, memory.workingSetSize]))
    for (const { contents, end } of [...this.#open]) if ((taken.get(contents.getOSProcessId()) ?? 0) > MOST_MEMORY_KB) end("TookTooMuch")
  }
}

/** Both a piece of a look and a scene run behind these same limits. Each kind has a separate pool of empty sessions. */
export class ClosedSessions {
  readonly #preload: string
  readonly #scheme: string
  readonly #rate: number
  readonly #places: Place[] = []

  constructor(folder: string, scheme: string, rate: number) {
    this.#preload = join(folder, "editor.cjs")
    this.#scheme = scheme
    this.#rate = rate
  }

  async open(reply: Reply, crashed: () => void, signal?: AbortSignal): Promise<ClosedWindow & { readonly contents: WebContents, readonly root: string }> {
    signal?.throwIfAborted()
    const place = await this.#freePlace()
    place.root = this.#scheme + "://" + randomUUID() + "/"
    place.reply = reply
    const window = new BrowserWindow({
      show: false, width: SIDE, height: SIDE,
      webPreferences: {
        // Drawn off screen it goes on also while Workbench is minimised or shows something else.
        offscreen: true, backgroundThrottling: false,
        sandbox: true, contextIsolation: true, nodeIntegration: false, session: place.session, preload: this.#preload, additionalArguments: [PROGRAM_SWITCH],
        // Chromium's own way to paint HTML into a canvas. It is switched on in these windows alone.
        enableBlinkFeatures: "CanvasDrawElement",
      },
    })
    const { webContents: contents } = window
    contents.setAudioMuted(true)
    contents.setFrameRate(this.#rate)
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp")
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    contents.on("will-navigate", event => event.preventDefault())
    // The document puts each program into a frame of its own, which is written out in it.
    contents.on("will-frame-navigate", event => { if (event.url !== "about:srcdoc") event.preventDefault() })
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      signal?.removeEventListener("abort", close)
      place.root = ""
      delete place.reply
      // On Windows destroying a scene's window releases its renderer even in an endless loop. Crashing it first
      // can block Workbench for several seconds per scene. Keep Electron's existing shutdown for programs and other systems.
      if (!contents.isDestroyed() && (process.platform !== "win32" || this.#scheme === PROGRAM_SCHEME)) contents.forcefullyCrashRenderer()
      if (!window.isDestroyed()) window.destroy()
      // Only a session that was cleared may ever be used by another document.
      void place.session.clearStorageData().then(() => { place.isTaken = false }, (error: unknown) => console.error("Could not clear a closed window: " + safeCause(error)))
    }
    contents.once("render-process-gone", () => {
      if (closed) return
      close()
      crashed()
    })
    signal?.addEventListener("abort", close, { once: true })
    try {
      signal?.throwIfAborted()
      await window.loadURL(place.root)
      signal?.throwIfAborted()
      const { port1, port2 } = new MessageChannelMain()
      contents.postMessage(PROGRAM_CHANNEL, null, [port1])
      return { port: port2, close, contents, root: place.root }
    } catch (error) {
      close()
      throw error
    }
  }

  async #freePlace(): Promise<Place> {
    const free = this.#places.find(({ isTaken }) => !isTaken)
    if (free) {
      free.isTaken = true
      return free
    }
    const session = ownSession(this.#scheme + "-" + (this.#places.length + 1))
    const place: Place = { session, root: "", isTaken: true }
    this.#places.push(place)
    const own = (url: string) => place.root.length > 0 && url.startsWith(place.root)
    session.protocol.handle(this.#scheme, request => own(request.url) && place.reply ? place.reply(request) : new Response(null, { status: 404 }))
    session.webRequest.onBeforeRequest(({ url }, decide) => decide({ cancel: !own(url) && !url.startsWith("data:") && !url.startsWith("blob:") }))
    session.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))
    session.setPermissionCheckHandler(() => false)
    session.on("will-download", event => event.preventDefault())
    await session.setProxy(NO_NET)
    return place
  }

}
