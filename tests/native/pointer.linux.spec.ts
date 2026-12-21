import { execFile } from "node:child_process"
import { promisify } from "node:util"

import type { ElectronApplication, Locator, Page } from "@playwright/test"
import type { RestartEffect } from "@workbench/contracts"

import { dataOf } from "../e2e/agent-session.ts"
import { answerRestart, tell } from "../e2e/host-messages.ts"
import { expect, screen, siteOf, test, views } from "../e2e/workbench.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const SEGMENT = "22222222-2222-4222-8222-222222222222"
const shot = (name: string) => `artifacts/screens/linux-pointer-${name}.png`

test.skip(process.platform !== "linux", "Runs in tests/native/linux/Dockerfile")

const run = promisify(execFile)
type Point = readonly [x: number, y: number]

/** The mouse and the keyboard of the desktop. Playwright only reads where things are. */
class Hands {
  readonly #app: ElectronApplication

  constructor(app: ElectronApplication) {
    this.#app = app
  }

  async click(point: Point): Promise<void> {
    await this.#move(point)
    await run("xdotool", ["click", "1"])
  }

  /** Clicks a control in its middle, once it stands still. `inside` is the corner of a site in the window. */
  async press(control: Locator, inside: Point = [0, 0]): Promise<void> {
    await expect(control).toBeEnabled()
    await control.scrollIntoViewIfNeeded()
    const place = () => control.evaluate(async element => {
      await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished))
      const { left, top, width, height } = element.getBoundingClientRect()
      return [left + width / 2, top + height / 2] as const
    })
    const [x, y] = await place()
    await this.click([inside[0] + x, inside[1] + y])
  }

  async drag(from: Point, [right, down]: Point): Promise<void> {
    await this.#move(from)
    const { stdout } = await run("xdotool", ["getmouselocation", "--shell"])
    const [x = 0, y = 0] = [...stdout.matchAll(/^[XY]=(\d+)$/gm)].map(([, value]) => Number(value))
    await run("xdotool", ["mousedown", "1"])
    for (const part of [0.1, 0.3, 0.6, 1]) await run("xdotool", ["mousemove", "--sync", `${Math.round(x + right * part)}`, `${Math.round(y + down * part)}`, "sleep", "0.1"])
    await run("xdotool", ["mouseup", "1"])
  }

  async type(text: string): Promise<void> {
    await run("xdotool", ["type", "--delay", "30", text])
  }

  async key(name: string): Promise<void> {
    await run("xdotool", ["key", name])
  }

  async #move([x, y]: Point): Promise<void> {
    const corner = await this.#app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getContentBounds())
    if (!corner) throw new Error("There is no window")
    await run("xdotool", ["mousemove", `${Math.round(corner.x + x)}`, `${Math.round(corner.y + y)}`, "sleep", "0.1"])
  }
}

/** The sizes of the terminal text are a choice of radio buttons, every other control a button. */
const button = (window: Page, name: string) => window.getByRole(name.endsWith(" terminal text") ? "radio" : "button", { name, exact: true })
const state = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const [window] = BrowserWindow.getAllWindows()
  return { fullscreen: window?.isFullScreen(), maximized: window?.isMaximized(), place: window?.getPosition() }
})

test("#1 #11 #19 #20 #25 a real mouse and keyboard reach every screen, the bar, the terminal and a result", async ({ computer, products, start }) => {
  const { mentat, fuseki } = products
  mentat.member = fuseki.member = "member"
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  mentat.records.set(SEGMENT, { title: "Solo developers" })
  mentat.page = "<h1>Canvas</h1><button onclick=\"out.textContent = 'pressed'\">On the site</button><p id=out></p>"
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
  const { app, window } = await start()
  await products.serve(app, "mentat", "fuseki")
  await products.serveTools(app)
  const hands = new Hands(app)
  const press = (name: string) => hands.press(button(window, name))
  const current = (name: string) => expect(button(window, name)).toHaveAttribute("aria-current", "page")

  await test.step("first start and the three screens", async () => {
    await expect(button(window, "Continue")).toBeEnabled()
    await window.screenshot({ path: shot("first-start") })
    await press("Set up later")
    await current("Workspace")
    await press("Settings")
    await expect(window.getByRole("heading", { name: "Agents and tools" })).toBeVisible()
    await press("Routines")
    await current("Routines")
    await press("Workspace")
    await current("Workspace")
  })

  await test.step("product tabs and the site", async () => {
    await press("Mentat")
    await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
    await press("Fuseki")
    await expect(window.locator(".status .connected")).toHaveText("Signed in to 2 of 3 sites")
    await expect(button(window, "Fuseki")).toHaveAttribute("aria-pressed", "true")
    await press("Mentat")
    await expect(button(window, "Mentat")).toHaveAttribute("aria-pressed", "true")
    const site = siteOf(app, mentat)
    const corner = (await views(app)).find(({ visible }) => visible)?.bounds
    if (!site || !corner) throw new Error("Mentat isn't on the screen")
    await hands.press(site.getByRole("button", { name: "On the site" }), [corner.x, corner.y])
    await expect(site.locator("#out")).toHaveText("pressed")
  })

  await test.step("Settings leads to a product's tab, and the agent starts", async () => {
    await press("Settings")
    await hands.press(window.getByRole("radio", { name: "Claude Code" }))
    await press("Open Mentat")
    await expect(button(window, "Mentat")).toHaveAttribute("aria-pressed", "true")
    await press("Settings")
    await press("Continue")
    await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  })

  await test.step("the agent picker and typing in the terminal", async () => {
    await press("New tab")
    await press("Codex")
    await expect(window.locator(".status")).toContainText("Codex ready")
    // Back to the first tab. A second Claude Code in the same folder would take some of the requests below, which the
    // test can't address to one of them, and put their messages into its own tab, out of sight.
    const first = window.getByRole("group", { name: "Sessions" }).getByRole("button", { name: /^Claude Code in Workbench/ })
    await hands.press(first)
    await expect(first).toHaveAttribute("aria-pressed", "true")
    await expect(window.locator(".status")).toContainText("Claude Code ready")
    const terminal = screen(window, "Claude Code terminal")
    await expect(terminal).toContainText("> ")
    // Somewhere else has the keyboard first, so the click on the terminal is what brings it back.
    await press("Workspace")
    await hands.press(window.getByRole("region", { name: "Claude Code terminal" }))
    await hands.type("hello")
    await hands.key("Return")
    await expect(terminal).toContainText("you said hello")
  })

  await test.step("console options", async () => {
    const size = () => window.locator(".terminal:not(.xterm)").evaluate(element => parseFloat(getComputedStyle(element).fontSize))
    // The text starts at Smallest, 0.85 of Standard, so the step measures from Standard.
    const smallest = await size()
    await press("Console options")
    await press("Standard terminal text")
    await expect.poll(size).toBeCloseTo(smallest / 0.85, 1)
    const standard = await size()
    await press("Console options")
    await press("Larger terminal text")
    await expect.poll(size).toBeCloseTo(standard * 1.15, 1)
    await press("Console options")
    await press("Smallest terminal text")
    await expect.poll(size).toBeCloseTo(smallest, 1)
  })

  await test.step("full screen and back, with the button and with Escape", async () => {
    await press("Full screen")
    await expect.poll(async () => (await state(app)).fullscreen).toBe(true)
    await press("Exit full screen")
    await expect.poll(async () => (await state(app)).fullscreen).toBe(false)
    await press("Full screen")
    await expect.poll(async () => (await state(app)).fullscreen).toBe(true)
    await hands.key("Escape")
    await expect.poll(async () => (await state(app)).fullscreen).toBe(false)
  })

  await test.step("the empty bar moves the window, and its buttons don't", async () => {
    const { place: [x = 0, y = 0] = [] } = await state(app)
    const bar = await window.locator(".titlebar .grow").evaluate(element => {
      const { left, width } = element.getBoundingClientRect()
      return [left + width / 2, (element.parentElement?.getBoundingClientRect().height ?? 0) / 2] as const
    })
    await hands.drag(bar, [60, 45])
    // The window manager takes over a little after the mouse began to move, so the window moves less than the mouse.
    await expect.poll(async () => {
      const { place: [right = 0, down = 0] = [] } = await state(app)
      return right > x + 20 && down > y + 15
    }).toBe(true)
    const { place: moved } = await state(app)
    const settings = await button(window, "Settings").boundingBox()
    if (!settings) throw new Error("Settings isn't on the screen")
    await hands.drag([settings.x + settings.width / 2, settings.y + settings.height / 2], [-40, -30])
    expect((await state(app)).place).toEqual(moved)
    await window.screenshot({ path: shot("moved") })
  })

  const ask = (tool: string, request: object) => computer.ask("claude", tool, { request })
  await test.step("a result in the list of changes", async () => {
    await press("Workspace")
    await ask("mentat_update_entry", { projectId: PROJECT, entryId: SEGMENT, title: "Solo" })
    await expect(window.getByRole("list", { name: /^Messages of / })).toContainText("Solo")
    await press("Fuseki")
    await expect(button(window, "Fuseki")).toHaveAttribute("aria-pressed", "true")
    await press("Solo")
    await expect(button(window, "Mentat")).toHaveAttribute("aria-pressed", "true")
    await expect.poll(() => siteOf(app, mentat)?.url()).toBe(mentat.addressOf(SEGMENT))
  })

  await test.step("console messages: an older one opens with the mouse and with Enter, and a question is answered", async () => {
    const list = { title: "Mentat · Workbench", summary: "1 open", rows: [{ webUrl: mentat.addressOf(SEGMENT), title: "Solo", code: "CS.SOLO-1", state: "Open" }] }
    const LIST = "Mentat · Workbench, 1 record"
    const QUESTION = "Who should approve the menu?"
    await computer.ask("claude", "show_list", list)
    const answered = computer.ask("claude", "ask", { question: QUESTION, options: ["Me", "Ramona"] })
    await expect(window.getByRole("group", { name: QUESTION })).toBeVisible()
    await press(LIST)
    await expect(window.getByRole("button", { name: "Mentat · Workbench, 1 open", expanded: true })).toBeFocused()
    await window.screenshot({ path: shot("messages-opened") })
    await press("Ramona")
    expect(dataOf(await answered)).toEqual({ answer: "Ramona" })
    await computer.ask("claude", "show_list", { ...list, title: "Mentat · Later" })
    const folded = window.getByRole("button", { name: `${QUESTION} Answered Ramona`, expanded: false })
    await expect(folded).toBeVisible()
    // The answer gave the keyboard back to the terminal, whose cursor blinks without end.
    await expect(window.getByRole("region", { name: "Claude Code terminal" }).locator("textarea")).toBeFocused()
    await hands.key("F6")
    await hands.key("shift+Tab")
    await expect(folded).toBeFocused()
    await hands.key("Return")
    await expect(window.getByRole("button", { name: QUESTION, expanded: true })).toBeFocused()
    await hands.key("Return")
    await expect(folded).toBeFocused()
    await hands.key("Escape")
    await window.screenshot({ path: shot("messages-folded") })
  })

  const system = (index: number) => window.evaluate(at => {
    const { windowControlsOverlay } = navigator as unknown as { windowControlsOverlay: { getTitlebarAreaRect: () => DOMRect } }
    const { right, height } = windowControlsOverlay.getTitlebarAreaRect()
    return [right + (innerWidth - right) / 3 * (at + 0.5), height / 2] as const
  }, index)
  await test.step("an update and its restart question", async () => {
    const restart = window.locator(".update").getByRole("button")
    const question = window.locator(".messages .notice")
    await tell(app, { status: "ready", version: "0.2.0" })
    const effects: RestartEffect[] = [{ kind: "session", id: PROJECT, name: "Claude Code", folder: "/work/launch", agent: "claude-code" }]
    const accepted = await answerRestart(app, effects)
    await hands.press(restart)
    await expect(question).toContainText("Restarting ends Claude Code in launch")
    await window.screenshot({ path: shot("restart-question") })
    await press("Not now")
    await expect(question).toHaveCount(0)
    for (const name of ["Settings", "Routines"]) {
      await press(name)
      await hands.press(restart)
      await expect(question).toContainText("Restarting ends Claude Code in launch")
      await press("Not now")
      await expect(question).toHaveCount(0)
    }
    await press("Workspace")
    await hands.press(restart)
    await press("Restart now")
    await expect(restart).toHaveText("Restarting…")
    expect(await accepted()).toEqual([[], [], [], [], effects])
    await tell(app, undefined)
    await expect(restart).toHaveCount(0)
  })

  await test.step("the system's own window buttons", async () => {
    for (const maximized of [true, false]) {
      await hands.click(await system(1))
      await expect.poll(async () => (await state(app)).maximized).toBe(maximized)
    }
    const program = app.process()
    // Its place is known again a moment after the window has its old size.
    await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThan(1500)
    await hands.click(await system(2))
    await expect.poll(() => program.exitCode, { timeout: 60_000 }).toBe(0)
  })
})
