import { BACKGROUND_SWITCH } from "@workbench/contracts"
import { app, type BrowserWindow } from "electron"

import type { RoutineWork } from "../application/routine-work.ts"
import type { OpenLink } from "../domain/open-link.ts"
import { safeCause } from "./safe-cause.ts"
import { comeBack } from "./updater.ts"

/** The window and what works in it. */
export interface OpenWindow {
  readonly window: BrowserWindow
  /** Fills the window and shows it. */
  readonly show: () => Promise<void>
  /** Opens the page that a link outside of Workbench asked for, once the sites are known. */
  readonly follow: (link: OpenLink) => void
  /** Ends its installers, sign-ins and agents. */
  close(): Promise<void>
}

/** What goes on without a window. */
interface Core {
  readonly proven: { readonly promise: Promise<unknown> }
  readonly routines: RoutineWork
  dispose(): Promise<void>
}

interface LifetimeDependencies<Program extends Core> {
  readonly core: Promise<Program>
  readonly openWindow: (core: Program) => Promise<OpenWindow>
  /** The page that the arguments of a start ask for. */
  readonly linkFrom: (args: readonly string[]) => OpenLink | undefined
  /** Somebody asked for a window that can't open. */
  readonly failed: (error: unknown) => Promise<void>
}

/**
 * Keeps one copy of Workbench. It opens its window when somebody asks for it, and ends once neither a window nor a
 * routine needs it. Another start only brings its wish here: the window, or a check for routines that are due.
 */
export class Lifetime<Program extends Core> {
  readonly #deps: LifetimeDependencies<Program>
  #opened: Promise<OpenWindow> | undefined
  /** Ends with the work of the window that closed last. */
  #closing: Promise<void> = Promise.resolve()
  #leaving = false
  #stopped = false

  constructor(deps: LifetimeDependencies<Program>) {
    this.#deps = deps
    // Without a listener Electron would end the program here.
    app.on("window-all-closed", () => undefined)
    app.on("before-quit", event => {
      if (this.#stopped) return
      event.preventDefault()
      if (this.#leaving) return
      this.#leaving = true
      void this.#stop().catch(report).finally(() => {
        this.#stopped = true
        app.quit()
      })
    })
    app.on("second-instance", (_event, args) => {
      const isCheck = args.includes(BACKGROUND_SWITCH)
      // This copy can't open a window any more, so a new one starts as soon as it is gone. The helper asks again by itself.
      if (this.#leaving && !isCheck) comeBack(args.filter(argument => this.#deps.linkFrom([argument]) !== undefined))
      if (this.#leaving) return
      if (isCheck) void this.check()
      else void this.open(this.#deps.linkFrom(args)).catch(this.#deps.failed)
    })
  }

  /** Opens the window, or brings the one that is open to the front, and in it the page that a link asks for. */
  async open(link?: OpenLink): Promise<void> {
    const isNew = !this.#opened
    this.#opened ??= this.#create()
    const { window, show, follow } = await this.#opened
    if (link) follow(link)
    if (isNew) return show()
    if (window.isMinimized()) window.restore()
    window.focus()
  }

  /** Looks for routines that are due. A failure only waits for the next check. */
  async check(): Promise<void> {
    const { proven, routines } = await this.#deps.core
    await proven.promise
    await routines.check().catch(report)
    await this.#endOnceIdle()
  }

  async #create(): Promise<OpenWindow> {
    // The agents and installers of the last window share their folders with those of the next.
    await this.#closing
    const opened = await this.#deps.openWindow(await this.#deps.core)
    opened.window.once("closed", () => {
      if (this.#leaving) return
      this.#opened = undefined
      this.#closing = opened.close().catch(report)
      void this.#endOnceIdle()
    })
    return opened
  }

  async #endOnceIdle(): Promise<void> {
    const { routines } = await this.#deps.core
    await routines.idle()
    // Leaving waits for the work of a window that closed. Whoever opens Workbench meanwhile gets a new copy, in its newest version.
    if (!this.#opened) app.quit()
  }

  async #stop(): Promise<void> {
    const core = await this.#deps.core
    const opened = await this.#opened
    await Promise.all([this.#closing, opened?.close(), core.routines.dispose()])
    await core.dispose()
  }
}

function report(error: unknown): void {
  console.error(`a part of Workbench failed on its way: ${safeCause(error)}`)
}
