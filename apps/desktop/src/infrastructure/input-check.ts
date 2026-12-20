import type { BrowserWindow, WebContents } from "electron"

/** Long enough for a busy computer. A page that hears nothing until then is loaded again. */
const WAIT_MS = 3_000
const REPEAT_MS = 10
/** A window that stays deaf is shown too. It still says what Workbench does. */
const PAGES = 3
/** A JavaScript world of its own, so the check leaves nothing in the page. */
const WORLD = 1_000
/** The raw move comes at once. The other one waits for the first frame. */
const HEARD = "new Promise(heard => { for (const move of ['pointerrawupdate', 'mousemove']) addEventListener(move, () => heard(true), { capture: true, once: true }) })"

/**
 * Tells whether the window's page gets input, and loads the page again while it doesn't.
 *
 * Chromium hands input over inside the page's process, through a connection it makes while that process starts. When
 * that connection fails, Chromium doesn't notice: the page draws and runs, and neither mouse nor keyboard ever reaches
 * it. A new page gets a new way in.
 */
export class InputCheck {
  readonly #window: BrowserWindow
  readonly #failed: (page: number) => void
  #page = 0

  constructor(window: BrowserWindow, failed: (page: number) => void) {
    this.#window = window
    this.#failed = failed
  }

  /** False when this page is about to be replaced. Ask before the page shows its first control. */
  async passes(): Promise<boolean> {
    this.#page += 1
    const { webContents } = this.#window
    if (await hearsInput(webContents) || this.#window.isDestroyed()) return true
    this.#failed(this.#page)
    if (this.#page >= PAGES) return true
    webContents.reload()
    return false
  }
}

/** Moves the mouse in a corner of the page until the page notices, or until the time is up. */
async function hearsInput(contents: WebContents): Promise<boolean> {
  const { promise: late, resolve: giveUp } = Promise.withResolvers<boolean>()
  let x = 0
  const moves = setInterval(() => {
    if (!contents.isDestroyed()) contents.sendInputEvent({ type: "mouseMove", x: x ^= 1, y: 0 })
  }, REPEAT_MS)
  const limit = setTimeout(() => giveUp(false), WAIT_MS)
  try {
    const heard = contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: HEARD }]).then(() => true, () => false)
    return await Promise.race([heard, late])
  } finally {
    clearInterval(moves)
    clearTimeout(limit)
  }
}
