import type { ElectronApplication, Page } from "@playwright/test"
import type { RestartEffect } from "@workbench/contracts"

import { CLAUDE_VERSION } from "../fixtures/publishers.ts"
import { answerFromBrowser } from "./access.ts"
import { answerRestart, tell } from "./host-messages.ts"
import { expectEveryControl, HIT, WindowsPointer } from "./pointer.ts"
import { expect, recordBrowser, resize, row, screen, siteOf, test } from "./workbench.ts"

test.skip(process.platform !== "win32", "The container uses a real mouse in tests/native/pointer.linux.spec.ts")

const PROJECT = "11111111-1111-4111-8111-111111111111"
const [SEGMENT, OLD, OLDER] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"]

const button = (window: Page, name: string) => window.getByRole("button", { name, exact: true })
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
      mentat.records.set(OLD, { title: "Old", code: "CS-02", revision: 12 })
      mentat.records.set(OLDER, { title: "Older", code: "CS-03", revision: 12 })
      mentat.page = "<h1>Canvas</h1><button onclick=\"out.textContent = 'pressed'\">On the site</button><p id=out></p>"
      await computer.install("claude", { version: CLAUDE_VERSION, signedIn: true })
      const { app, window } = await start()
      await products.serve(app, "mentat", "fuseki")
      await products.serveAgents(app)
      const opened = await recordBrowser(app)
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
        await expectScreen(`Settings ${when}`, ["Back to Workspace", "Continue"])
        await press("Workspace")
        await expect(window.getByRole("region", { name: "Console" })).toBeVisible()
        await expectScreen(`Workspace ${when}`, ["Routines", "Settings", "Full screen", "Choose agent", "Console options", ...workspace])
        for (const [menu, choice] of [["Choose agent", "Codex"], ["Console options", "Larger terminal text"]] as const) {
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
        await expectScreens("without a site", ["Sign in to Mentat", "Sign in to Fuseki", "Sign in to Benevox"])

        await press("Sign in to Mentat")
        await expect(window.locator(".status .connected")).toHaveText("1 product connected")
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
        await pointer.press(row(window, "mentat").getByRole("button", { name: "Connect" }))
        await expect.poll(opened).toHaveLength(1)
        await answerFromBrowser((await opened())[0] ?? "")
        await expect(row(window, "mentat")).toContainText(/Ready.*Test/)
        await press("Workspace")
        await press("Sign in to another product")
        await press("Sign in to Fuseki")
        await expect(window.locator(".status .connected")).toHaveText("2 products connected")
        await expectScreen("Workspace with an offer to connect", ["Connect", "Not now"])
        await press("Not now")
        await expect(button(window, "Not now")).toHaveCount(0)

        // A result and a question, whose buttons are the ones that matter most.
        await computer.ask("claude", "mentat_update_entry", { request: { projectId: PROJECT, entryId: SEGMENT, title: "Solo" } })
        const waiting = computer.ask("claude", "mentat_delete_entry", { request: { projectId: PROJECT, entryId: OLD, canvasVersion: 12 } })
        await expect(button(window, "Delete")).toBeEnabled()
        await expectScreens("with a site and a question", ["Mentat", "Fuseki", "Reload website", "Sign in to another product", "Solo", "Cancel", "Delete"])
        await press("Delete")
        await waiting
        await expect(window.locator(".approval")).toContainText("Deleted")
        expect(mentat.records.all.map(({ id }) => id)).toEqual([SEGMENT, OLDER])

        // The notice of an update lies in the title bar, and what a restart or closing ends below it, on every screen.
        const asked = () => computer.ask("claude", "mentat_delete_entry", { request: { projectId: PROJECT, entryId: OLDER, canvasVersion: 12 } })
        const older = asked()
        await expect(button(window, "Delete")).toBeEnabled()
        await tell(app, { status: "ready", version: "0.2.0" })
        const effects: RestartEffect[] = [{ kind: "session", id: PROJECT, agent: "claude-code" }, { kind: "question", id: OLDER, code: "CS-03" }]
        const accepted = await answerRestart(app, effects)
        const restart = window.locator(".update").getByRole("button")
        const question = window.locator(".messages .notice")
        await expectScreens("with an update", ["Restart", "Cancel", "Delete"])
        await pointer.press(restart)
        await expect(question).toContainText("The question about deleting CS-03 goes away")
        await expectScreens("with the restart question", ["Restart", "Restart now", "Not now", "Cancel", "Delete"])
        // The narrowest bar has a second row for the update.
        await resize(app, window, 390, 844)
        const narrow = await expectEveryControl(window, pointer, "Workspace with the restart question at 390")
        for (const name of ["Workspace", "Restart", "Restart now", "Not now", "Delete"]) expect.soft(narrow).toContain(name)
        await resize(app, window, 1440, 900)
        await press("Not now")
        await expect(question).toHaveCount(0)
        await pressSystem(2)
        await expect(question).toContainText("Workbench still waits for your answer about deleting CS-03.")
        await expectScreen("Workspace with the question before closing", ["Close now", "Keep open", "Restart", "Cancel", "Delete"])
        await press("Keep open")
        await expect(question).toHaveCount(0)
        await press("Cancel")
        await older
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
