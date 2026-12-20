import type { Approval, RestartEffect, UpdateEvent } from "@workbench/contracts"
import type { ElectronApplication } from "@playwright/test"

import { openSite } from "./agent-session.ts"
import { expect, expectToFit, resize, row, slotOf, test, views } from "./workbench.ts"

const shot = (name: string) => `artifacts/screens/update-${name}.png`

/** Only a packaged Workbench updates itself, so these tests send the host's messages. tests/native/update.spec.ts has the real ones. */
async function tell(app: ElectronApplication, update: UpdateEvent["update"]): Promise<void> {
  const event: UpdateEvent = { type: "update", version: "0.1.0", ...(update && { update }) }
  await app.evaluate(({ BrowserWindow }, message) => BrowserWindow.getAllWindows()[0]?.webContents.send("workbench:event", message), event)
}

test("#37 a copy that can't update itself shows its version and offers nothing", async ({ start }) => {
  const { window } = await start()
  await expect(window.getByRole("button", { name: "Set up later" })).toBeVisible()
  await expect(row(window, "workbench")).toBeHidden()
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(row(window, "workbench")).toHaveText("Workbench0.1.0Installed")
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

const QUESTION: Approval = {
  id: "8d7f0c3e-5f0e-4a53-9a39-3f2a4f0f6a11", state: "waiting", product: "Fuseki", project: "Workbench", account: "member", title: "Old item", code: "KWB-9",
  consequence: "It can't be undone.", changedAtUtc: "2026-12-20T00:00:00Z",
}

/** Answers the window's wish to restart in place of the host, and records what the member accepted. */
async function answerRestart(app: ElectronApplication, effects: readonly RestartEffect[]): Promise<() => Promise<RestartEffect[][]>> {
  await app.evaluate(({ ipcMain }, open) => {
    const accepted: unknown[] = []
    Object.assign(globalThis, { accepted })
    ipcMain.removeHandler("workbench:restart")
    ipcMain.handle("workbench:restart", (_event, agreed: unknown[]) => {
      accepted.push(agreed)
      return agreed.length === open.length && !open.some(({ kind }) => kind === "deleting") ? [] : open
    })
  }, effects)
  return () => app.evaluate(() => (globalThis as unknown as { accepted: RestartEffect[][] }).accepted)
}

test("#37 a restart names what it would end, beside a waiting delete and a stopped change, at every width", async ({ products, start }) => {
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "fuseki")
  await tell(app, { status: "ready", version: "0.2.0" })
  await app.evaluate(({ BrowserWindow }, [sites, approval]) => {
    for (const event of [sites, approval]) BrowserWindow.getAllWindows()[0]?.webContents.send("workbench:event", event)
  }, [
    { type: "sites", open: [{ product: "fuseki", access: "member", load: "ready", held: true }], active: "fuseki" },
    { type: "approval", approval: QUESTION },
  ] as const)
  const effects: RestartEffect[] = [
    { kind: "session", id: QUESTION.id, agent: "claude-code" },
    { kind: "question", id: QUESTION.id, code: "KWB-9" },
    { kind: "agentUpdate", agent: "claude-code" },
  ]
  const accepted = await answerRestart(app, effects)
  const update = window.locator(".update")
  const question = window.locator(".restart")
  await expect(window.getByText("Workbench stopped a change on this page")).toBeVisible()
  await update.getByRole("button", { name: "Restart" }).click()
  await expect(question).toContainText("Restarting ends the Claude Code session")
  await expect(question).toContainText("The question about deleting KWB-9 goes away, and nothing is deleted.")
  await expect(question).toContainText("Claude Code is updating itself.")

  for (const page of ["Workspace", "Settings"] as const) {
    await window.getByRole("button", { name: page, exact: true }).click()
    for (const [width, height] of [[1440, 900], [940, 800], [745, 800], [390, 844]] as const) {
      await resize(app, window, width, height)
      await expectToFit(window)
      for (const button of [update.getByRole("button"), question.getByRole("button", { name: "Restart now" }), question.getByRole("button", { name: "Not now" })]) {
        await expect(button).toBeInViewport({ ratio: 1 })
      }
      if (page === "Settings") await expect(window.getByRole("button", { name: "Go to Workspace" })).toBeInViewport({ ratio: 1 })
      else {
        await expect(window.locator(".approval")).toBeInViewport()
        // The website moves down with its frame and never covers the question.
        await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
      }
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

test("#37 a restart waits for a delete that isn't confirmed yet", async ({ start }) => {
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await tell(app, { status: "ready", version: "0.2.0" })
  await answerRestart(app, [{ kind: "deleting", id: QUESTION.id, code: "KWB-9" }])
  await window.locator(".update").getByRole("button", { name: "Restart" }).click()
  const question = window.locator(".restart")
  await expect(question).toContainText("The delete of KWB-9 isn’t confirmed yet.")
  await expect(question.getByRole("button", { name: "Restart now" })).toHaveCount(0)
  await window.screenshot({ path: shot("restart-waits") })
  await question.getByRole("button", { name: "Close" }).click()
  await expect(question).toBeHidden()
})
