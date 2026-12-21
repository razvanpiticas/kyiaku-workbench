import type { ElectronApplication, Page } from "@playwright/test"
import type { RestartEffect } from "@workbench/contracts"

import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { dataOf } from "./agent-session.ts"
import { answerRestart, tell } from "./host-messages.ts"
import { expectEveryControl, HIT, WindowsPointer } from "./pointer.ts"
import { expect, resize, screen, siteOf, test } from "./workbench.ts"

test.skip(process.platform !== "win32", "The container uses a real mouse in tests/native/pointer.linux.spec.ts")

const PROJECT = "11111111-1111-4111-8111-111111111111"
const SEGMENT = "22222222-2222-4222-8222-222222222222"

/** The sizes of the terminal text are a choice of radio buttons, every other control a button. */
const button = (window: Page, name: string) => window.getByRole(name.endsWith(" terminal text") ? "radio" : "button", { name, exact: true })
const state = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => {
  const [window] = BrowserWindow.getAllWindows()
  return { maximized: window?.isMaximized(), minimized: window?.isMinimized(), fullscreen: window?.isFullScreen() }
})

async function maximize(app: ElectronApplication, on: boolean): Promise<void> {
  await app.evaluate(({ BrowserWindow }, full) => {
    const [window] = BrowserWindow.getAllWindows()
    if (full) window?.maximize()
    else window?.unmaximize()
  }, on)
  await expect.poll(async () => (await state(app)).maximized).toBe(on)
}

/** An empty spot of the title bar, between its last button on the left and the first one on the right. */
const emptyBar = (window: Page) => window.locator(".titlebar .grow").evaluate(element => {
  const { left, top, width, height } = element.getBoundingClientRect()
  const bar = element.parentElement?.getBoundingClientRect()
  return [left + width / 2, height > 0 ? top + height / 2 : (bar?.top ?? 0) + (bar?.height ?? 0) / 2] as const
})

/** The middle of the system's own window buttons, from left to right. */
const windowButtons = (window: Page) => window.evaluate(() => {
  const { windowControlsOverlay } = navigator as unknown as { windowControlsOverlay: { getTitlebarAreaRect: () => DOMRect } }
  const { right, height } = windowControlsOverlay.getTitlebarAreaRect()
  const each = (innerWidth - right) / 3
  return [0, 1, 2].map(index => [right + each * (index + 0.5), height / 2] as const)
})

for (const scale of [1, 1.5]) {
  test.describe(`at ${scale * 100}% display scale`, () => {
    test.use({ scale })
    test("#19 #20 every control of every screen gets its own clicks from Windows", async ({ computer, products, start }) => {
      test.setTimeout(900_000)
      const { mentat, fuseki } = products
      mentat.member = fuseki.member = "member"
      mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
      mentat.records.set(SEGMENT, { title: "Solo developers" })
      mentat.page = "<h1>Canvas</h1><button onclick=\"out.textContent = 'pressed'\">On the site</button><p id=out></p>"
      await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
      const { app, window } = await start()
      await products.serve(app, "mentat", "fuseki")
      await products.serveTools(app)
      expect(await window.evaluate(() => devicePixelRatio)).toBe(scale)
      const pointer = await WindowsPointer.over({ app, window })
      const press = (name: string) => pointer.press(button(window, name))
      const settled = () => expect(window.locator("[data-status=checking]")).toHaveCount(0)

      /** Presses one of the system's own buttons. The page hears a moment after a new size where they are. */
      const pressSystem = async (index: 0 | 1 | 2) => {
        const spot = async () => (await windowButtons(window))[index] ?? [0, 0] as const
        await expect.poll(async () => pointer.hit(await spot())).toBe([HIT.minimize, HIT.maximize, HIT.close][index])
        await pointer.click(await spot())
      }
      /** Every control of what is on screen, in both sizes of the window, and the empty bar between them. */
      const expectScreen = async (when: string, names: readonly string[]) => {
        for (const maximized of [false, true]) {
          await maximize(app, maximized)
          const where = `${when}, ${maximized ? "maximised" : "normal"}`
          await settled()
          const found = await expectEveryControl(window, pointer, where)
          for (const name of names) expect.soft(found, where).toContain(name)
          expect.soft(await pointer.hit(await emptyBar(window)), `${where}: the empty bar`).toBe(HIT.caption)
          await expect.soft.poll(async () => {
            const system = []
            for (const spot of await windowButtons(window)) system.push(await pointer.hit(spot))
            return system
          }, { message: `${where}: the window buttons` }).toEqual([HIT.minimize, HIT.maximize, HIT.close])
        }
        await maximize(app, false)
      }
      /** The three screens and the menus of Workspace. */
      const expectScreens = async (when: string, workspace: readonly string[]) => {
        await press("Routines")
        await expect(button(window, "Routines")).toHaveAttribute("aria-current", "page")
        await expectScreen(`Routines ${when}`, ["Workspace", "Settings"])
        await press("Settings")
        await expect(window.getByRole("heading", { name: "Agents and tools" })).toBeVisible()
        await expectScreen(`Settings ${when}`, ["Back to Workspace", "Continue", "Sign in to Benevox"])
        await press("Workspace")
        await expect(window.getByRole("region", { name: "Console" })).toBeVisible()
        await expectScreen(`Workspace ${when}`, ["Routines", "Settings", "Full screen", "New tab", "Console options", ...workspace])
        for (const [menu, choice] of [["New tab", "Codex"], ["Console options", "Larger terminal text"]] as const) {
          await press(menu)
          await expect(button(window, menu)).toHaveAttribute("aria-expanded", "true")
          await expectScreen(`${menu} ${when}`, [choice])
          await press(menu)
          await expect(button(window, menu)).toHaveAttribute("aria-expanded", "false")
        }
      }

      try {
        await expect(button(window, "Continue")).toBeEnabled()
        await expectScreen("First start", ["Set up later", "Continue"])
        await press("Continue")
        await expect(screen(window, "Claude Code terminal")).toContainText("> ")
        await expectScreens("without a site", ["Mentat", "Fuseki", "Benevox", "Reload website"])

        await press("Mentat")
        await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
        const site = siteOf(app, mentat)
        if (!site) throw new Error("Mentat has no view")
        await expect(site.getByRole("button", { name: "On the site" })).toBeVisible()
        // The site counts from its own corner.
        const inside = await site.getByRole("button", { name: "On the site" }).boundingBox()
        const slot = await window.locator(".slot").boundingBox()
        if (!inside || !slot) throw new Error("The site isn't on the screen")
        expect(await pointer.click([slot.x + inside.x + inside.width / 2, slot.y + inside.y + inside.height / 2])).toBe(HIT.client)
        await expect(site.locator("#out")).toHaveText("pressed")

        await press("Settings")
        await press("Open Mentat")
        await expect(button(window, "Mentat")).toHaveAttribute("aria-pressed", "true")
        await press("Settings")
        await press("Sign in to Fuseki")
        await expect(window.locator(".status .connected")).toHaveText("Signed in to 2 of 3 sites")

        await computer.ask("claude", "mentat_update_entry", { request: { projectId: PROJECT, entryId: SEGMENT, title: "Solo" } })
        await expectScreens("with a site and a result", ["Mentat", "Fuseki", "Benevox", "Reload website", "Solo"])

        // The newest message is whole, and an older one is a line that a press opens and folds again.
        const [LIST, OPEN] = ["Mentat · Workbench, 1 record", "Mentat · Workbench, 1 open"]
        await computer.ask("claude", "show_list", { title: "Mentat · Workbench", summary: "1 open", rows: [{ webUrl: mentat.addressOf(SEGMENT), title: "Solo", code: "CS.SOLO-1", state: "Open" }] })
        const answered = computer.ask("claude", "ask", { question: "Who should approve the menu?", options: ["Me", "Ramona"] })
        await expect(window.getByRole("group", { name: "Who should approve the menu?" })).toBeVisible()
        await expectScreen("Workspace with messages", [LIST, "Me", "Ramona"])
        await press(LIST)
        await expect(window.getByRole("button", { name: OPEN, expanded: true })).toBeFocused()
        await expectScreen("Workspace with an older message open", [OPEN, "Solo", "Me", "Ramona"])
        // A second press in one place within half a second would be a double click.
        await window.waitForTimeout(600)
        await press(OPEN)
        await expect(window.getByRole("button", { name: LIST, expanded: false })).toBeVisible()
        await press("Ramona")
        expect(dataOf(await answered)).toEqual({ answer: "Ramona" })

        // The notice of an update lies in the title bar, and what a restart ends below it, on every screen.
        await tell(app, { status: "ready", version: "0.2.0" })
        const effects: RestartEffect[] = [{ kind: "session", id: PROJECT, name: "Claude Code", folder: "/work/launch", agent: "claude-code" }, { kind: "changes", count: 1 }]
        const accepted = await answerRestart(app, effects)
        const restart = window.locator(".update").getByRole("button")
        const question = window.locator(".messages .notice")
        await expectScreens("with an update", ["Restart"])
        await pointer.press(restart)
        await expect(question).toContainText("The console’s list of one change goes away")
        await expectScreens("with the restart question", ["Restart", "Restart now", "Not now"])
        // The narrowest bar has a second row for the update.
        await resize(app, window, 390, 844)
        const narrow = await expectEveryControl(window, pointer, "Workspace with the restart question at 390")
        for (const name of ["Workspace", "Restart", "Restart now", "Not now"]) expect.soft(narrow).toContain(name)
        await resize(app, window, 1440, 900)
        await press("Not now")
        await expect(question).toHaveCount(0)
        await pointer.press(restart)
        await press("Restart now")
        await expect(restart).toHaveText("Restarting…")
        expect(await accepted()).toEqual([[], [], effects])
        await tell(app, { status: "failed", version: "0.2.0", failure: { code: "offline", reason: "The download was interrupted.", recovery: "retry" } })
        await expectScreen("Workspace after a failed update", ["Retry"])

        await press("Full screen")
        await expect.poll(async () => (await state(app)).fullscreen).toBe(true)
        await press("Exit full screen")
        await expect.poll(async () => (await state(app)).fullscreen).toBe(false)
        for (const maximized of [true, false]) {
          await pressSystem(1)
          await expect.poll(async () => (await state(app)).maximized).toBe(maximized)
        }
        await pressSystem(0)
        await expect.poll(async () => (await state(app)).minimized).toBe(true)
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.restore())
        await expect.poll(async () => (await state(app)).minimized).toBe(false)
        const program = app.process()
        await pressSystem(2)
        await expect.poll(() => program.exitCode, { timeout: 60_000 }).toBe(0)
      } finally {
        pointer.end()
      }
    })
  })
}
