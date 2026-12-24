import type { RestartEffect, UpdateEvent } from "@workbench/contracts"

import { openSite } from "./agent-session.ts"
import { answerRestart, send, tell } from "./host-messages.ts"
import { DECLARED_VERSION, expect, expectToFit, resize, row, slotOf, test, views } from "./workbench.ts"

const shot = (name: string) => `artifacts/screens/update-${name}.png`

test("#37 a copy that can't update itself shows its version and offers nothing", async ({ start }) => {
  const { window } = await start()
  await expect(window.getByRole("button", { name: "Set up later" })).toBeVisible()
  await expect(row(window, "workbench")).toBeHidden()
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(row(window, "workbench")).toHaveText(`Workbench${DECLARED_VERSION}Installed`)
  await expect(row(window, "workbench").getByRole("button")).toHaveCount(0)
  expect(await window.evaluate(() => self.workbench.retryUpdate().then(() => "done", String))).toContain("can't update itself")
  expect(await window.evaluate(() => self.workbench.restart([]).then(() => "done", String))).toContain("can't update itself")
})

test("#37 and #38 every state of an update reads the same on every page and width", async ({ start }) => {
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Settings" }).click()
  const workbench = row(window, "workbench")
  const notice = window.locator(".update")

  await tell(app, { status: "checking" })
  await expect(workbench).toHaveText("Workbench0.1.0Checking…")
  await tell(app, { status: "current" })
  await expect(workbench).toHaveText("Workbench0.1.0Up to date")
  await tell(app, { status: "unchecked" })
  await expect(workbench).toContainText("Not checkedRetryThe release list couldn’t be reached.")
  await tell(app, { status: "downloading", version: "0.2.0", progress: 0.42 })
  await expect(workbench).toContainText("0.1.0 · 0.2.0 nextDownloading… 42%")
  await expect(workbench.getByRole("progressbar")).toBeVisible()
  await expect(notice).toBeEmpty()
  await window.screenshot({ path: shot("downloading") })

  const failed: UpdateEvent["update"] = { status: "failed", version: "0.2.0", failure: { code: "offline", reason: "The download was interrupted.", recovery: "retry" } }
  for (const [name, update, text, action] of [
    ["ready", { status: "ready", version: "0.2.0" }, "0.2.0 is ready", "Restart"],
    ["failed", failed, "Update failed", "Retry"],
  ] as const) {
    await tell(app, update)
    await expect(notice.getByRole("button", { name: action })).toBeVisible()
    await expect(notice).toContainText(text)
    for (const page of ["Settings", "Workspace"] as const) {
      await window.getByRole("button", { name: page, exact: true }).click()
      for (const [width, height] of [[1440, 900], [940, 800], [745, 800], [390, 844]] as const) {
        await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(...size), [width, height] as [number, number])
        await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThanOrEqual(width + 2)
        expect(await window.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${page} at ${width}`).toBeLessThanOrEqual(0)
        // The words say what the button is for. Neither the navigation nor the system's window buttons cover it.
        // Those report their place a moment after a resize.
        await expect.poll(() => window.evaluate(() => {
          const words = document.querySelector(".update span")
          const [text, button, navigation] = [".update span", ".update button", "nav"].map(selector => document.querySelector(selector)?.getBoundingClientRect())
          if (!words || !text || !button || !navigation) return false
          const overlay = (navigator as Navigator & { windowControlsOverlay?: { getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay
          const free = overlay?.getTitlebarAreaRect()
          const clear = button.right <= (free?.right || innerWidth) || button.right <= innerWidth && button.top >= (free?.bottom ?? 0)
          const whole = text.width + 1 > words.scrollWidth && text.height >= 16
          return whole && (text.left >= navigation.right || text.top >= navigation.bottom) && button.left >= text.right && clear
        }), `${page} at ${width}`).toBe(true)
        await window.screenshot({ path: shot(`${name}-${page.toLowerCase()}-${width}`) })
      }
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1440, 900))
    }
  }
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(workbench).toContainText("The download was interrupted.")
})

test("#37 a restart names what it would end, beside a stopped change, at every width", async ({ products, start }) => {
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "fuseki")
  await tell(app, { status: "ready", version: "0.2.0" })
  await send(app, { type: "sites", tabs: [{ product: "fuseki", access: "member", load: "ready", held: true }], active: "fuseki" })
  const effects: RestartEffect[] = [
    { kind: "session", id: crypto.randomUUID(), name: "Claude Code", folder: "/work/launch", agent: "claude-code" },
    { kind: "starting", agent: "codex" },
    { kind: "changes", count: 2 },
    { kind: "agentUpdate", agent: "claude-code" },
  ]
  const accepted = await answerRestart(app, effects)
  const update = window.locator(".update")
  const question = window.locator(".restart")
  await expect(window.getByText("Workbench stopped a change on this page")).toBeVisible()
  await update.getByRole("button", { name: "Restart" }).click()
  await expect(question).toContainText("Restarting ends Claude Code in launch")
  await expect(question).toContainText("The start of Codex is cancelled.")
  await expect(question).toContainText("The console’s list of 2 changes goes away. The changes stay saved.")
  await expect(question).toContainText("Claude Code is updating itself.")

  for (const page of ["Workspace", "Settings"] as const) {
    await window.getByRole("button", { name: page, exact: true }).click()
    for (const [width, height] of [[1440, 900], [940, 800], [745, 800], [390, 844]] as const) {
      await resize(app, window, width, height)
      await expectToFit(window)
      for (const button of [update.getByRole("button"), question.getByRole("button", { name: "Restart now" }), question.getByRole("button", { name: "Not now" })]) {
        await expect(button).toBeInViewport({ ratio: 1 })
      }
      // The website moves down with its frame and never covers the question.
      if (page === "Workspace") await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
      await window.screenshot({ path: shot(`restart-${page.toLowerCase()}-${width}`) })
    }
  }
  await resize(app, window, 1440, 900)
  await question.getByRole("button", { name: "Not now" }).click()
  await expect(question).toBeHidden()
  await expect(update.getByRole("button", { name: "Restart" })).toBeEnabled()
  await update.getByRole("button", { name: "Restart" }).click()
  await question.getByRole("button", { name: "Restart now" }).click()
  await expect(question).toBeHidden()
  await expect(update.getByRole("button", { name: "Restarting…" })).toBeDisabled()
  expect(await accepted()).toEqual([[], [], effects])
})

test("#37 the restart question takes the keyboard, and Escape puts it away", async ({ start }) => {
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await tell(app, { status: "ready", version: "0.2.0" })
  await answerRestart(app, [{ kind: "session", id: crypto.randomUUID(), name: "Claude Code", folder: "/work/launch", agent: "claude-code" }])
  const restart = window.locator(".update").getByRole("button", { name: "Restart" })
  const question = window.getByRole("alertdialog", { name: "Restart Workbench" })
  await restart.focus()
  await window.keyboard.press("Enter")
  await expect(question).toContainText("Restarting ends Claude Code in launch")
  // The safe answer comes first.
  await expect(question.getByRole("button", { name: "Not now" })).toBeFocused()
  await window.keyboard.press("Shift+Tab")
  await expect(question.getByRole("button", { name: "Restart now" })).toBeFocused()
  await window.keyboard.press("Escape")
  await expect(question).toBeHidden()
  await expect(restart).toBeFocused()
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isFullScreen())).toBe(false)
})
