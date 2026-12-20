import { execFile } from "node:child_process"
import { promisify } from "node:util"

import type { ElectronApplication, Locator, Page } from "@playwright/test"
import type { RestartEffect } from "@workbench/contracts"

import { answerFromBrowser } from "../e2e/access.ts"
import { dataOf } from "../e2e/agent-session.ts"
import { answerRestart, tell } from "../e2e/host-messages.ts"
import { expect, recordBrowser, row, screen, siteOf, test, views } from "../e2e/workbench.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const [SEGMENT, OLD, OLDER] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"]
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

const button = (window: Page, name: string) => window.getByRole("button", { name, exact: true })
const state = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const [window] = BrowserWindow.getAllWindows()
  return { fullscreen: window?.isFullScreen(), maximized: window?.isMaximized(), place: window?.getPosition() }
})

test("#1 #11 #19 #20 #25 #31 a real mouse and keyboard reach every screen, the bar, the terminal, a result and a question", async ({ computer, products, start }) => {
  const { mentat, fuseki } = products
  mentat.member = fuseki.member = "member"
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  mentat.records.set(SEGMENT, { title: "Solo developers" })
  mentat.records.set(OLD, { title: "Old", code: "CS-02", revision: 12 })
  mentat.records.set(OLDER, { title: "Older", code: "CS-03", revision: 12 })
  mentat.page = "<h1>Canvas</h1><button onclick=\"out.textContent = 'pressed'\">On the site</button><p id=out></p>"
  await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
  await computer.install("codex", { version: CODEX_VERSION, signedIn: true })
  const { app, window } = await start()
  await products.serve(app, "mentat", "fuseki")
  await products.serveAgents(app)
  const opened = await recordBrowser(app)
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
    await press("Sign in to Mentat")
    await expect(window.locator(".status .connected")).toHaveText("1 product connected")
    await press("Sign in to another product")
    await press("Sign in to Fuseki")
    await expect(window.locator(".status .connected")).toHaveText("2 products connected")
    await expect(button(window, "Fuseki")).toHaveAttribute("aria-pressed", "true")
    await press("Mentat")
    await expect(button(window, "Mentat")).toHaveAttribute("aria-pressed", "true")
    const site = siteOf(app, mentat)
    const corner = (await views(app)).find(({ visible }) => visible)?.bounds
    if (!site || !corner) throw new Error("Mentat isn't on the screen")
    await hands.press(site.getByRole("button", { name: "On the site" }), [corner.x, corner.y])
    await expect(site.locator("#out")).toHaveText("pressed")
  })

  await test.step("the agent gets access in Settings and starts", async () => {
    await press("Settings")
    await hands.press(window.getByRole("radio", { name: "Claude Code" }))
    await hands.press(row(window, "mentat").getByRole("button", { name: "Connect" }))
    await expect.poll(opened).toHaveLength(1)
    await answerFromBrowser((await opened())[0] ?? "")
    await expect(row(window, "mentat")).toContainText(/Ready.*Test/)
    await press("Continue")
    await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  })

  await test.step("the agent picker and typing in the terminal", async () => {
    await press("Choose agent")
    await press("Codex")
    await expect(window.locator(".status")).toContainText("Codex ready")
    await press("Choose agent")
    await press("Claude Code")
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
    const before = await size()
    await press("Console options")
    await press("Larger terminal text")
    await expect.poll(size).toBeCloseTo(before * 1.2, 1)
    await press("Console options")
    await press("Standard terminal text")
    await expect.poll(size).toBeCloseTo(before, 1)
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
    await expect(window.getByRole("list", { name: "Changes" })).toContainText("Solo")
    await press("Fuseki")
    await expect(button(window, "Fuseki")).toHaveAttribute("aria-pressed", "true")
    await press("Solo")
    await expect(button(window, "Mentat")).toHaveAttribute("aria-pressed", "true")
    await expect.poll(() => siteOf(app, mentat)?.url()).toBe(mentat.addressOf(SEGMENT))
  })

  await test.step("Cancel and Delete in a question", async () => {
    const remove = () => ask("mentat_delete_entry", { projectId: PROJECT, entryId: OLD, canvasVersion: 12 })
    const heading = window.locator(".approval").getByRole("heading")
    const first = remove()
    await press("Cancel")
    expect(dataOf(await first)).toMatchObject({ outcome: "refused", answer: { state: "cancelled" } })
    await expect(heading).toHaveText("Cancelled")
    expect(mentat.records.all.map(({ id }) => id)).toContain(OLD)
    const second = remove()
    await expect(heading).toHaveText("Delete “Old”?")
    await window.screenshot({ path: shot("question") })
    await press("Delete")
    expect(dataOf(await second)).toMatchObject({ outcome: "answered", answer: { state: "deleted" } })
    await expect(heading).toHaveText("Deleted")
    expect(mentat.records.all.map(({ id }) => id)).not.toContain(OLD)
  })

  const system = (index: number) => window.evaluate(at => {
    const { windowControlsOverlay } = navigator as unknown as { windowControlsOverlay: { getTitlebarAreaRect: () => DOMRect } }
    const { right, height } = windowControlsOverlay.getTitlebarAreaRect()
    return [right + (innerWidth - right) / 3 * (at + 0.5), height / 2] as const
  }, index)
  await test.step("an update, its restart question and the question before closing", async () => {
    const restart = window.locator(".update").getByRole("button")
    const question = window.locator(".messages .notice")
    await tell(app, { status: "ready", version: "0.2.0" })
    const effects: RestartEffect[] = [{ kind: "session", id: PROJECT, agent: "claude-code" }]
    const accepted = await answerRestart(app, effects)
    await hands.press(restart)
    await expect(question).toContainText("Restarting ends the Claude Code session")
    await window.screenshot({ path: shot("restart-question") })
    await press("Not now")
    await expect(question).toHaveCount(0)
    for (const name of ["Settings", "Routines"]) {
      await press(name)
      await hands.press(restart)
      await expect(question).toContainText("Restarting ends the Claude Code session")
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

    const waiting = ask("mentat_delete_entry", { projectId: PROJECT, entryId: OLDER, canvasVersion: 12 })
    await expect(button(window, "Delete")).toBeEnabled()
    await hands.click(await system(2))
    await expect(question).toContainText("Workbench still waits for your answer about deleting CS-03.")
    await press("Keep open")
    await expect(question).toHaveCount(0)
    await press("Cancel")
    expect(dataOf(await waiting)).toMatchObject({ outcome: "refused", answer: { state: "cancelled" } })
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
