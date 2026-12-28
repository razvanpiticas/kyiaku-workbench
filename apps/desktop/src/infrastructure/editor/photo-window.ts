import type { Result } from "@workbench/contracts"
import { BrowserWindow, type Certificate, type Session, type WebContents } from "electron"

import type { PagePhoto, PagePhotos, WantedPhoto } from "../../application/editor/page-photos.ts"
import { ownSession } from "../own-session.ts"
import { PublicNet } from "./public-net.ts"

/** As wide as a page is on a usual screen. */
const WIDTH = 1440
/** One picture is as high as a screen and a half, so its letters can still be read. */
const HEIGHT = 1200
const MOST_PICTURES = 5
const QUALITY = 70
const LOADS_WITHIN_MS = 20_000
/** What moves in when it comes into view has come in by then. */
const SETTLES_MS = 700
const ENDS_AFTER_MS = 60_000

const refusal = (reason: string): Result<never> => ({ ok: false, error: { code: "invalid", reason, recovery: "review" } })
const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms) })

/**
 * Draws a public page for an agent whose own shell can't start a browser. Its window is hidden, has a process of its own in
 * Chromium's sandbox, no preload, no rights and no storage that lasts, and nobody is signed in there. It reaches addresses of the
 * internet alone, by HTTPS (`PublicNet`). One page at a time.
 */
export class PhotoWindow implements PagePhotos {
  #session: Session | undefined
  #last: Promise<unknown> = Promise.resolve()

  take(wanted: WantedPhoto, signal: AbortSignal): Promise<Result<PagePhoto>> {
    const photo = this.#last.then(() => signal.aborted ? refusal("Cancelled") : this.#take(wanted, signal))
    this.#last = photo.catch(() => undefined)
    return photo
  }

  async #take(wanted: WantedPhoto, signal: AbortSignal): Promise<Result<PagePhoto>> {
    const [session, net] = [this.#ownSession(), await PublicNet.open()]
    // Without its usual exception the way out counts for the addresses of this computer too.
    await session.setProxy({ proxyRules: net.rules, proxyBypassRules: "<-loopback>" })
    const window = new BrowserWindow({
      show: false, width: WIDTH, height: HEIGHT, useContentSize: true,
      webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true, session },
    })
    const { webContents: contents } = window
    contents.setAudioMuted(true)
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp")
    contents.setWindowOpenHandler(() => ({ action: "deny" }))
    // Unasked, Electron shows a site that wants one the member's first fitting certificate.
    contents.on("select-client-certificate", (event, _url, _certificates, choose) => {
      event.preventDefault()
      // Electron's types let none be chosen in the same event of `app` alone.
      const answer = choose as (certificate?: Certificate) => void
      answer()
    })
    const end = () => {
      if (!contents.isDestroyed()) contents.forcefullyCrashRenderer()
      if (!window.isDestroyed()) window.destroy()
    }
    // A page that never comes to rest hears nothing, so its process ends.
    const late = setTimeout(end, ENDS_AFTER_MS)
    signal.addEventListener("abort", end, { once: true })
    try {
      return await photograph(contents, wanted)
    } catch {
      return refusal(`${wanted.url} could not be shown. It has to be a public page that opens without a sign-in, by https. Ask the member for a picture of it, or go by its code.`)
    } finally {
      clearTimeout(late)
      signal.removeEventListener("abort", end)
      end()
      net.close()
      await Promise.all([session.clearStorageData(), session.clearCache(), session.closeAllConnections()])
    }
  }

  /** Electron never lets go of a session, so there is one for all pages, and it is empty before each. */
  #ownSession(): Session {
    if (this.#session) return this.#session
    const session = ownSession("page-photo")
    session.webRequest.onBeforeRequest(({ url }, decide) => decide({ cancel: !["https:", "data:", "blob:"].some(own => url.startsWith(own)) }))
    session.setPermissionRequestHandler((_contents, _permission, decide) => decide(false))
    session.setPermissionCheckHandler(() => false)
    session.on("will-download", event => event.preventDefault())
    this.#session = session
    return session
  }
}

async function photograph(contents: WebContents, { url, isDark, fromPx }: WantedPhoto): Promise<Result<PagePhoto>> {
  // Without any page there is no process yet that could be told about colours.
  await contents.loadURL("about:blank")
  const { debugger: page } = contents
  page.attach()
  const send = <Answer>(method: string, params: object = {}) => page.sendCommand(method, params) as Promise<Answer>
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: isDark ? "dark" : "light" }] })
  if (!await arrivesAt(contents, url) || !contents.getURL().startsWith("https:")) throw new Error("The page didn't come.")

  // From here on nobody but the page itself leads it anywhere, and it stays.
  contents.on("will-navigate", event => event.preventDefault())
  const jpegs: Uint8Array[] = []
  let [y, heightPx] = [fromPx, Number.POSITIVE_INFINITY]
  while (jpegs.length < MOST_PICTURES && y < heightPx) {
    await send("Runtime.evaluate", { expression: `window.scrollTo({ top: ${y}, behavior: "instant" })` })
    await wait(SETTLES_MS)
    // The last picture of a page begins higher than asked, because it can't be scrolled further.
    const { cssContentSize, cssVisualViewport } = await send<{ cssContentSize: { height: number }, cssVisualViewport: { pageY: number, clientHeight: number } }>("Page.getLayoutMetrics")
    heightPx = Math.ceil(cssContentSize.height)
    if (y >= heightPx) break
    const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: QUALITY })
    jpegs.push(Buffer.from(data, "base64"))
    y = Math.max(y + 1, Math.ceil(cssVisualViewport.pageY + cssVisualViewport.clientHeight))
  }
  if (jpegs.length === 0) return refusal(`The page is ${heightPx} high, and nothing of it stands below ${fromPx}.`)
  return { ok: true, value: { title: contents.getTitle(), url: contents.getURL(), widthPx: WIDTH, heightPx, nextPx: y < heightPx ? y : null, jpegs } }
}

/**
 * Opens an address, and waits for the page that is there in the end: one may lead itself on by script or a refresh, while it
 * loads or right after. Some pages never end loading, and are there long before.
 *
 * @returns Whether that page came.
 */
async function arrivesAt(contents: WebContents, url: string): Promise<boolean> {
  const untilMs = performance.now() + LOADS_WITHIN_MS
  let isThere = false
  contents.on("did-navigate", () => { isThere = true })
  contents.on("did-fail-load", (_event, _code, _reason, _url, isMainFrame) => { if (isMainFrame) isThere = false })
  // It rejects as well when another page took the place of this one.
  contents.loadURL(url).catch(() => undefined)
  do {
    const stopped = new Promise<void>(resolve => { contents.once("did-stop-loading", resolve) })
    if (contents.isLoadingMainFrame()) await Promise.race([stopped, wait(Math.max(0, untilMs - performance.now()))])
    await wait(SETTLES_MS)
  } while (contents.isLoadingMainFrame() && performance.now() < untilMs)
  return isThere
}
