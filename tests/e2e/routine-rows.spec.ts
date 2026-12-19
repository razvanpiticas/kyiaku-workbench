import type { Page } from "@playwright/test"

import { answerFromBrowser, openSettings } from "./access.ts"
import { openRoutines } from "./routines.ts"
import { expect, leave, recordBrowser, row, test, type Products, type Workbench } from "./workbench.ts"

const NIGHTLY = { name: "Nightly distiller", schedule: "0 2 * * *", timeZone: "Europe/Bucharest", isEnabled: true }

/** Opens Workbench for a member of Mentat whose Claude Code has its own access to it. */
async function connectMentat(products: Products, start: () => Promise<Workbench>): Promise<Workbench> {
  products.mentat.member = "member"
  const { app, window } = await start()
  await products.serve(app, "mentat")
  await products.serveAgents(app)
  const opened = await recordBrowser(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Sign in to Mentat" }).click()
  await openSettings(window)
  await row(window, "mentat").getByRole("button", { name: "Connect" }).click()
  await expect.poll(opened).toHaveLength(1)
  await answerFromBrowser((await opened())[0] ?? "")
  await expect(row(window, "mentat")).toContainText(/Ready.*Test/)
  return { app, window }
}

test("#34 a routine's name without any space stays in its column at every width", async ({ products, start }) => {
  test.skip(process.platform === "linux", "The container has no keyring, so no agent has access there.")
  products.mentat.routines = [{ ...NIGHTLY, project: "Shop", name: `Averyverylong${"routinename".repeat(12)}` }]
  const { app, window } = await connectMentat(products, start)
  await openRoutines(window)
  const routine = window.getByRole("region", { name: "Routines on this computer" }).getByRole("listitem")
  for (const [width, height] of [[1440, 900], [1586, 992], [1920, 1080], [390, 844]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height), { width, height })
    await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThanOrEqual(width)
    const fits = await routine.evaluate(element => {
      const name = element.querySelector("strong")
      const state = element.querySelector(".state")?.getBoundingClientRect()
      const sheet = element.closest(".setup")
      if (!name || !state || !sheet) throw new Error("The row isn't complete")
      const text = document.createRange()
      text.selectNodeContents(name)
      return { apart: text.getBoundingClientRect().right <= state.left, sideways: sheet.scrollWidth > sheet.clientWidth }
    })
    expect([width, fits]).toEqual([width, { apart: true, sideways: false }])
    await window.screenshot({ path: `artifacts/screens/routines-long-${width}.png` })
  }
})

for (const { where, use } of [
  { where: "Settings checks it", use: async (window: Page) => { await row(window, "mentat").getByRole("button", { name: "Test" }).click() } },
  { where: "Routines reads with it", use: openRoutines },
]) {
  test(`#13 #34 an agent's access survives closing Workbench while ${where}`, async ({ products, start }) => {
    test.skip(process.platform === "linux", "The container has no keyring, so no agent has access there.")
    products.mentat.routines = [{ ...NIGHTLY, project: "Shop" }]
    const { app, window } = await connectMentat(products, start)
    const renewals = () => products.mentat.calls.filter(({ url }) => url.endsWith("/token")).length
    const before = renewals()
    // Mentat takes the old access back at once, and its answer with the new one is still on its way.
    products.server.slow = { match: /mentat.*\/token$/, milliseconds: 1500 }
    await use(window)
    await expect.poll(renewals).toBe(before + 1)
    await leave(app)
    products.server.slow = undefined

    const again = await start()
    await products.serveAgents(again.app)
    await openRoutines(again.window)
    await expect(again.window.getByRole("region", { name: "Routines on this computer" }).getByRole("listitem")).toHaveText([/^Mentat · Shop · Nightly distiller/])
  })
}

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
