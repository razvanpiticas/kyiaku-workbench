import { randomUUID } from "node:crypto"
import { join } from "node:path"

import { PROGRAM_CHANNEL, PROGRAM_SWITCH } from "@workbench/contracts/editor-wire"
import { app, BrowserWindow, MessageChannelMain, type Session } from "electron"

import type { ClosedWindow, ClosedWindows, WhyEnded } from "../../application/editor/program-pages.ts"
import { ownSession } from "../own-session.ts"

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
interface Place {
  readonly session: Session
  document: string
  isTaken: boolean
}

interface Open {
  readonly window: BrowserWindow
  readonly end: (why: WhyEnded) => void
}

/** Windows for code that somebody wrote for a look: hidden, each a process of its own in Chromium's sandbox, without net, links, storage that lasts or rights. */
export class ProgramWindows implements ClosedWindows {
  readonly #preload: string
  readonly #places: Place[] = []
  readonly #open = new Set<Open>()
  #watch: NodeJS.Timeout | undefined

  /** @param folder Where the built preload of the pages that edit videos lies. */
  constructor(folder: string) {
    this.#preload = join(folder, "editor.cjs")
  }

  async open(document: string, ended: (why: WhyEnded) => void): Promise<ClosedWindow> {
    const place = await this.#freePlace()
    place.document = document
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
    contents.setFrameRate(PICTURES_A_SECOND)
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp")
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    contents.on("will-navigate", event => event.preventDefault())
    // The document puts each program into a frame of its own, which is written out in it.
    contents.on("will-frame-navigate", event => { if (event.url !== "about:srcdoc") event.preventDefault() })
    const close = () => {
      if (!this.#open.delete(open)) return
      if (this.#open.size === 0) clearInterval(this.#watch)
      // A loop that never ends hears nothing, so its process ends. Electron ends it, although Linux writes a crash report then: when
      // the system ended it, the page of Benevox that held the other end of the port crashed with it.
      if (!contents.isDestroyed()) contents.forcefullyCrashRenderer()
      window.destroy()
      place.document = ""
      void place.session.clearStorageData().finally(() => { place.isTaken = false })
    }
    const open: Open = {
      window,
      end: why => {
        if (!this.#open.has(open)) return
        close()
        ended(why)
      },
    }
    if (this.#open.size === 0) this.#watch = setInterval(() => this.#look(), WATCH_EVERY_MS)
    this.#open.add(open)
    contents.on("render-process-gone", () => open.end("Crashed"))
    try {
      await window.loadURL(`${PROGRAM_SCHEME}://${randomUUID()}/`)
    } catch (error) {
      close()
      throw error
    }
    const { port1, port2 } = new MessageChannelMain()
    contents.postMessage(PROGRAM_CHANNEL, null, [port1])
    return { port: port2, close }
  }

  async #freePlace(): Promise<Place> {
    const free = this.#places.find(({ isTaken }) => !isTaken)
    if (free) {
      free.isTaken = true
      return free
    }
    const session = ownSession(`program-${this.#places.length + 1}`)
    const place: Place = { session, document: "", isTaken: true }
    this.#places.push(place)
    session.protocol.handle(PROGRAM_SCHEME, () => new Response(place.document, { headers: { "content-type": "text/html; charset=utf-8" } }))
    session.webRequest.onBeforeRequest(({ url }, decide) => decide({ cancel: ![`${PROGRAM_SCHEME}:`, "data:", "blob:"].some(own => url.startsWith(own)) }))
    session.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))
    session.setPermissionCheckHandler(() => false)
    session.on("will-download", event => event.preventDefault())
    await session.setProxy(NO_NET)
    return place
  }

  /** One that takes too much memory would take it from everything else on this computer. */
  #look(): void {
    const taken = new Map(app.getAppMetrics().map(({ pid, memory }) => [pid, memory.workingSetSize]))
    for (const { window, end } of [...this.#open]) if ((taken.get(window.webContents.getOSProcessId()) ?? 0) > MOST_MEMORY_KB) end("TookTooMuch")
  }
}
