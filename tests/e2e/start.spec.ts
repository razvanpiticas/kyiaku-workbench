import { join } from "node:path"

import { expect, test } from "./workbench.ts"

test.use({ before: join(import.meta.dirname, "..", "fixtures", "deaf-page.mjs") })

test("#1 a window whose page gets no input loads it again before it shows a control", async ({ computer, start }) => {
  const { window } = await start({ DEAF_PAGES: "1" })
  await window.getByRole("radio", { name: "Codex" }).click()
  await expect(window.getByRole("radio", { name: "Codex" })).toBeChecked()
  expect(await computer.settings()).toMatchObject({ selected: { agent: "codex" } })
})

test("#1 a window that never gets input still shows itself", async ({ start }) => {
  const { app, window } = await start({ DEAF_PAGES: "100" })
  await expect(window.getByRole("heading", { name: "Set up your workspace" })).toBeVisible()
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(true)
})
