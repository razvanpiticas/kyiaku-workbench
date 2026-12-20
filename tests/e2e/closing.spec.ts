import { AGENTS } from "./agent-session.ts"
import { approve, openSession } from "./deletes.ts"
import { expectWholeQuestion } from "./question.ts"
import { closeWindow, expect, expectToFit, hasKeyring, leave, resize, test } from "./workbench.ts"

test.skip(!hasKeyring, "An agent gets no access without a keyring")

const [CLAUDE, CODEX] = AGENTS
const shot = (name: string) => `artifacts/screens/closing-${name}.png`

test("#31 closing the window while a delete waits says so first, and then takes the question back", async ({ computer, products, start }) => {
  const { app, window, panel, remove, left, used } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  const notice = window.locator(".closing")
  const waiting = remove()
  void waiting.catch(() => undefined)
  await expect(panel.getByRole("heading")).toContainText("Delete “")

  await closeWindow(app)
  await expect(notice).toContainText("Workbench still waits for your answer about deleting CS-02. If you close it now, nothing is deleted.")
  for (const page of ["Workspace", "Settings"] as const) {
    await window.getByRole("button", { name: page, exact: true }).click()
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      await resize(app, window, width, height)
      await expectToFit(window)
      for (const name of ["Close now", "Keep open"]) await expect(notice.getByRole("button", { name })).toBeInViewport({ ratio: 1 })
      if (page === "Workspace") await expectWholeQuestion(panel, ["CS-02", "This can’t be undone."])
      await window.screenshot({ path: shot(`waits-${page.toLowerCase()}-${width}`) })
    }
  }
  // The question is still there, and its answer ends what there was to say about closing.
  await notice.getByRole("button", { name: "Keep open" }).click()
  await expect(notice).toHaveCount(0)
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await expect(panel.getByRole("heading")).toContainText("Delete “")
  await closeWindow(app)
  await expect(notice).toBeVisible()
  await panel.getByRole("button", { name: "Cancel" }).click()
  expect((await waiting).isError).toBe(true)
  await expect(notice).toHaveCount(0)

  void remove().catch(() => undefined)
  await expect(panel.getByRole("heading")).toContainText("Delete “")
  // The second half of a double click closes nothing. Both come at once, because a busy computer could be slower.
  await app.evaluate(({ BrowserWindow }) => {
    const [open] = BrowserWindow.getAllWindows()
    open?.close()
    open?.close()
  })
  await expect(notice).toBeVisible()
  const program = app.process()
  expect(program.exitCode).toBeNull()
  // Nobody reads in less time than a click counts after.
  await window.waitForTimeout(1000)
  await notice.getByRole("button", { name: "Close now" }).click()
  await expect.poll(() => program.exitCode, { timeout: 60_000 }).toBe(0)
  expect([left().length, used("delete_entry")]).toEqual([2, 0])

  const again = await start()
  await expect(again.window.getByRole("button", { name: "Start session" })).toBeVisible()
  await expect(again.window.locator(".approval")).toHaveCount(0)
})

test("#32 an approved delete that ends while Workbench closes is shown at the next start", async ({ computer, products, start }) => {
  const { app, window, panel, realm, remove, left, used } = await openSession({ computer, products, start }, CODEX, "fuseki")
  const notice = window.locator(".closing")
  void remove().catch(() => undefined)
  await expect(panel.getByRole("heading")).toContainText("Delete “")
  await closeWindow(app)
  await expect(notice).toContainText("still waits for your answer about deleting KWB-7")
  // The product takes the delete and says nothing yet.
  const release = products.server.hold(/mcp\.fuseki/)
  await approve(panel)
  await expect(notice).toContainText("The delete of KWB-7 isn’t confirmed yet. If you close Workbench now, the next start shows how it ended.")
  await window.screenshot({ path: shot("deleting") })
  await window.waitForTimeout(1000)
  const program = app.process()
  await notice.getByRole("button", { name: "Close now" }).click()
  await expect.poll(() => window.isClosed()).toBe(true)
  expect(program.exitCode).toBeNull()
  release()
  await expect.poll(() => program.exitCode, { timeout: 60_000 }).toBe(0)
  expect([left(), used("delete_work_item")]).toEqual([["OTHER-1"], 1])

  const again = await start()
  await products.serveAgents(again.app)
  const outcome = again.window.locator(".approval")
  await expect(outcome.getByRole("heading")).toHaveText("Deleted")
  await expect(outcome).toContainText("Fuseki confirmed that “KWB-7” is deleted.")
  expect(used("delete_work_item")).toBe(1)
  expect(realm.records.keys).toMatchObject([{ outcome: "Completed" }])
  await outcome.getByRole("button", { name: "Close" }).click()
  // Once it was shown, nothing holds the window.
  await leave(again.app)
})

test("#32 a window that waited for an outcome closes freely once the member saw it", async ({ computer, products, start }) => {
  const { app, window, panel, remove, left } = await openSession({ computer, products, start }, CODEX, "fuseki")
  const waiting = remove()
  await expect(panel.getByRole("heading")).toContainText("Delete “")
  const release = products.server.hold(/mcp\.fuseki/)
  await approve(panel)
  await closeWindow(app)
  const notice = window.locator(".closing")
  await expect(notice).toContainText("The delete of KWB-7 isn’t confirmed yet.")
  release()
  await expect(panel.getByRole("heading")).toHaveText("Deleted")
  await expect(notice).toHaveCount(0)
  expect((await waiting).isError).toBeFalsy()
  expect(left()).toEqual(["OTHER-1"])
  await leave(app)
})
