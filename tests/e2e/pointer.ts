import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { join } from "node:path"
import { createInterface, type Interface } from "node:readline"

import type { ElectronApplication, Locator, Page } from "@playwright/test"

import { expect } from "./workbench.ts"

/** What Windows says about a point of a window. Every other answer belongs to the edge of the window. */
export const HIT = { client: 1, caption: 2, minimize: 8, maximize: 9, close: 20 } as const

type Point = readonly [x: number, y: number]

/**
 * A mouse that asks the window who gets a click before it makes one, like Windows does. Playwright sends its clicks into
 * the page, so it never notices that the title bar, a site or another window takes them first.
 */
export class WindowsPointer {
  readonly #window: Page
  readonly #program: ChildProcessWithoutNullStreams
  readonly #answers: Interface
  readonly #ended: Promise<never>

  private constructor(window: Page, program: ChildProcessWithoutNullStreams) {
    this.#window = window
    this.#program = program
    this.#answers = createInterface(program.stdout)
    this.#ended = new Promise((_resolve, reject) => program.once("exit", code => reject(new Error(`The pointer ended with code ${code}`))))
    // Nobody waits for it at the end of a test.
    this.#ended.catch(() => undefined)
  }

  static async over({ app, window }: { app: ElectronApplication, window: Page }): Promise<WindowsPointer> {
    const handle = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getNativeWindowHandle().readBigInt64LE().toString())
    const script = join(import.meta.dirname, "..", "fixtures", "pointer.ps1")
    const program = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Window", handle ?? "0"], {
      // A PowerShell 7 parent leaves a module path that Windows PowerShell can't use.
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH")),
    })
    program.stderr.pipe(process.stderr)
    return new WindowsPointer(window, program)
  }

  /** Who gets a click at this point of the page. */
  hit(point: Point): Promise<number> {
    return this.#ask("hit", point)
  }

  /** Clicks at this point of the page and says who got it. */
  click(point: Point): Promise<number> {
    return this.#ask("click", point)
  }

  /** Clicks a control in its middle. */
  async press(control: Locator): Promise<void> {
    await expect(control).toBeEnabled()
    await control.scrollIntoViewIfNeeded()
    const box = await control.boundingBox()
    if (!box) throw new Error("The control isn't on the screen")
    expect(await this.click([box.x + box.width / 2, box.y + box.height / 2]), `Who gets a click on ${control}`).toBe(HIT.client)
  }

  end(): void {
    this.#program.stdin.end()
  }

  async #ask(action: "hit" | "click", [x, y]: Point): Promise<number> {
    // The page counts in pixels of its own.
    const scale = await this.#window.evaluate(() => devicePixelRatio)
    const answer = new Promise<string>(resolve => this.#answers.once("line", resolve))
    this.#program.stdin.write(`${action} ${Math.floor(x * scale)} ${Math.floor(y * scale)}\n`)
    return Number(await Promise.race([answer, this.#ended]))
  }
}

interface Control {
  readonly name: string
  readonly enabled: boolean
}

/**
 * Clicks every control that the window shows, and expects each click to reach exactly that control. The page only notes
 * the clicks: nothing happens because of them. Returns the names of the controls.
 */
export async function expectEveryControl(window: Page, pointer: WindowsPointer, when: string): Promise<string[]> {
  const controls = await window.evaluate(watchControls)
  let last: Point | undefined
  try {
    for (const [index, { name, enabled }] of controls.entries()) {
      const [spot, topmost] = await window.evaluate(placeOf, index)
      // A list that scrolled puts the next control under the mouse, where Workbench takes a fast press for a double click.
      if (last && Math.hypot(spot[0] - last[0], spot[1] - last[1]) < 10) await window.waitForTimeout(600)
      last = spot
      const hit = await pointer.click(spot)
      const what = `${when}: ${name} at ${spot.map(Math.round).join()}, where the page shows ${topmost}`
      expect.soft(hit, `${what}: who gets the click`).toBe(HIT.client)
      if (hit === HIT.client && enabled) {
        await expect.soft.poll(() => window.evaluate(takeClick), { message: `${what}: the control that was clicked`, timeout: 5_000 }).toBe(index)
      }
    }
  } finally {
    await window.evaluate(() => (globalThis as unknown as Watched).watched.end())
  }
  return controls.map(({ name }) => name)
}

interface Watched {
  watched: { readonly controls: readonly Element[], clicked: number | undefined, readonly end: () => void }
}

function watchControls(): Control[] {
  // The terminal's own text field lies outside of the window. Its pane is one large control of its own.
  const controls = [...document.querySelectorAll("button, input, a[href], textarea, select, [role=button]")]
    .filter(element => !element.closest(".xterm") && element.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
  const ending = new AbortController()
  const options = { capture: true, signal: ending.signal }
  const watched: Watched["watched"] = { controls, clicked: undefined, end: () => ending.abort() }
  const note = (event: Event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.type !== "click") return
    const target = event.target as Element
    watched.clicked = controls.findIndex(control => control.contains(target) || [...(control as HTMLInputElement).labels ?? []].some(label => label.contains(target)))
  }
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) addEventListener(type, note, options)
  Object.assign(globalThis, { watched })
  return controls.map(control => ({
    name: control.getAttribute("aria-label") ?? ((control.textContent || (control as HTMLInputElement).labels?.[0]?.textContent) ?? control.tagName),
    enabled: !(control as HTMLButtonElement).disabled,
  }))
}

/** The middle of the control, and what the page itself has on top there, which tells a covered control from a lost click. */
function placeOf(index: number): [Point, string] {
  const control = (globalThis as unknown as Watched).watched.controls[index]
  if (!control?.isConnected) throw new Error("The control is gone")
  control.scrollIntoView({ block: "nearest" })
  const { left, top, width, height } = control.getBoundingClientRect()
  const spot: Point = [left + width / 2, top + height / 2]
  const topmost = document.elementFromPoint(...spot)
  const described = topmost === null ? "nothing" : `${topmost.tagName.toLowerCase()}.${[...topmost.classList].join(".")} "${(topmost.textContent ?? "").slice(0, 40)}"`
  return [spot, control.contains(topmost) ? "the control" : described]
}

function takeClick(): number | undefined {
  const { watched } = globalThis as unknown as Watched
  const { clicked } = watched
  watched.clicked = undefined
  return clicked
}
