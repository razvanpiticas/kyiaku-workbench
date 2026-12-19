import { answerFromBrowser, openSettings } from "./access.ts"
import { openRoutines } from "./routines.ts"
import { expect, recordBrowser, row, test } from "./workbench.ts"

const NIGHTLY = { name: "Nightly distiller", schedule: "0 2 * * *", timeZone: "Europe/Bucharest", isEnabled: true }

test("#34 #36 Routines lists what the products scheduled, read with the selected agent's own access", async ({ products, start }) => {
  test.skip(process.platform === "linux", "The container has no keyring, so no agent has access there.")
  products.mentat.member = products.fuseki.member = "member"
  products.mentat.routines = [{ ...NIGHTLY, project: "Shop" }, { ...NIGHTLY, project: "Club", isEnabled: false }]
  products.fuseki.routines = [{ ...NIGHTLY, project: "Launch", name: "Weekly linker", schedule: "0 3 * * 1" }]
  const { app, window } = await start()
  await products.serve(app, "mentat", "fuseki")
  await products.serveAgents(app)
  const opened = await recordBrowser(app)
  const list = window.getByRole("region", { name: "Routines on this computer" })
  await openRoutines(window)
  await expect(list).toContainText("No routines available")
  await expect(list).toContainText("Connect Claude Code to Mentat in Settings to see its routines.")
  await expect(list).toContainText("Connect Claude Code to Fuseki in Settings to see its routines.")
  await expect(list.getByRole("alert")).toHaveCount(0)
  await window.screenshot({ path: "artifacts/screens/routines-unconnected.png" })

  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await window.getByRole("button", { name: "Sign in to Mentat" }).click()
  await window.getByRole("button", { name: "Sign in to another product" }).click()
  await window.getByRole("button", { name: "Sign in to Fuseki" }).click()
  await expect(window.locator(".status .connected")).toHaveText("2 products connected")
  // A website sign-in gives no agent anything.
  await openRoutines(window)
  await expect(list).toContainText("No routines available")

  const connect = async (product: string, count: number) => {
    await openSettings(window)
    await row(window, product).getByRole("button", { name: "Connect" }).click()
    await expect.poll(opened).toHaveLength(count)
    await answerFromBrowser((await opened())[count - 1] ?? "")
    await expect(row(window, product)).toContainText(/Ready.*Test/)
  }
  await connect("mentat", 1)
  await openRoutines(window)
  const rows = list.getByRole("listitem")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText(/^Mentat · Shop · Nightly distillerNext .*Off$/)
  await expect(rows.nth(1)).toHaveText("Mentat · Club · Nightly distillerOff")
  await expect(list).toContainText("Connect Claude Code to Fuseki in Settings to see its routines.")
  await expect(window.getByText("No routines available")).toBeHidden()

  await connect("fuseki", 2)
  await openRoutines(window)
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(2)).toContainText("Fuseki · Launch · Weekly linker")
  await window.screenshot({ path: "artifacts/screens/routines-rows.png" })

  // One product that fails takes nothing from the other, and neither does it from the helper's own state.
  products.fuseki.brokenTool = "list_routines"
  products.mentat.agent = "noOrganisation"
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await expect(list.getByRole("alert")).toContainText("Access denied. Mentat doesn't let agent@example.test use its tools through an agent.")
  await expect(list.getByRole("alert")).toContainText("The routines of Fuseki couldn't be read.")
  await expect(rows).toHaveCount(0)
  await expect(window.getByRole("region", { name: "Helper on this computer" })).toContainText(/Disabled.*Unavailable/)
  await window.screenshot({ path: "artifacts/screens/routines-unread.png" })
  products.fuseki.brokenTool = undefined
  products.mentat.agent = "ready"
  await list.getByRole("button", { name: "Retry" }).click()
  await expect(rows).toHaveCount(3)
  await expect(list.getByRole("alert")).toHaveCount(0)

  // Products that never answer are each named, and hold nothing else up.
  products.server.silent = /mcp\./
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await expect(list).toContainText("Checking…")
  await expect(list.getByRole("alert")).toContainText("Mentat didn't answer in time.", { timeout: 20_000 })
  await expect(list.getByRole("alert")).toContainText("Fuseki didn't answer in time.")
  await window.screenshot({ path: "artifacts/screens/routines-timeout.png" })
  products.server.silent = undefined
  await list.getByRole("button", { name: "Retry" }).click()
  await expect(rows).toHaveCount(3)

  // Settings and Routines check the same access at the same time, and it survives.
  for (let visit = 0; visit < 4; visit += 1) {
    await openSettings(window)
    await window.getByRole("button", { name: "Routines", exact: true }).click()
  }
  await expect(rows).toHaveCount(3)
  await openSettings(window)
  for (const product of ["mentat", "fuseki"]) await expect(row(window, product)).toContainText(/Ready.*Test/)

  // The other agent has its own access, which is none.
  await window.getByRole("radio", { name: "Codex" }).click()
  await openRoutines(window)
  await expect(list).toContainText("Connect Codex to Mentat in Settings to see its routines.")
  await expect(rows).toHaveCount(0)

  const asked = [products.mentat, products.fuseki].flatMap(({ calls }) => calls.flatMap(({ tool }) => tool ?? []))
  expect(new Set(asked)).toEqual(new Set(["server_info", "list_portfolios", "list_projects", "list_routines"]))
})
