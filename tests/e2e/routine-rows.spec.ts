import { openSite } from "./agent-session.ts"
import { openRoutines } from "./routines.ts"
import { expect, resize, shorten, test } from "./workbench.ts"

const NIGHTLY = { name: "Nightly distiller", schedule: "0 2 * * *", timeZone: "Europe/Bucharest", isEnabled: true }

test("#34 a routine's name without any space stays in its column at every width", async ({ products, start }) => {
  products.mentat.routines = [{ ...NIGHTLY, project: "Shop", name: `Averyverylong${"routinename".repeat(12)}` }]
  const { app, window } = await start()
  await products.serveTools(app)
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await openRoutines(window)
  const routine = window.getByRole("region", { name: "Routines on this computer" }).getByRole("listitem")
  for (const [width, height] of [[1440, 900], [1586, 992], [1920, 1080], [390, 844]] as const) {
    await resize(app, window, width, height)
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

test("#34 #36 Routines lists what the products scheduled, read as the account on each product's tab", async ({ products, start }) => {
  products.mentat.routines = [{ ...NIGHTLY, project: "Shop" }, { ...NIGHTLY, project: "Club", isEnabled: false }]
  products.fuseki.routines = [{ ...NIGHTLY, project: "Launch", name: "Weekly linker", schedule: "0 3 * * 1" }]
  const { app, window } = await start()
  await products.serveTools(app)
  const list = window.getByRole("region", { name: "Routines on this computer" })
  await openRoutines(window)
  await expect(list).toContainText("No routines available")
  await expect(list).toContainText("Sign in to Mentat to see its routines.")
  await expect(list).toContainText("Sign in to Fuseki to see its routines.")
  await expect(list.getByRole("alert")).toHaveCount(0)
  await window.screenshot({ path: "artifacts/screens/routines-signed-out.png" })

  const signIn = async (product: "mentat" | "fuseki") => {
    await window.getByRole("button", { name: "Workspace", exact: true }).click()
    await openSite(products, app, window, product)
    await openRoutines(window)
  }
  await signIn("mentat")
  const rows = list.getByRole("listitem")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText(/^Mentat · Shop · Nightly distillerNext .*Off$/)
  await expect(rows.nth(1)).toHaveText("Mentat · Club · Nightly distillerOff")
  await expect(list).toContainText("Sign in to Fuseki to see its routines.")
  await expect(window.getByText("No routines available")).toBeHidden()

  await signIn("fuseki")
  await expect(rows).toHaveCount(3)
  await expect(rows.nth(2)).toContainText("Fuseki · Launch · Weekly linker")
  await window.screenshot({ path: "artifacts/screens/routines-rows.png" })

  // One product that fails takes nothing from the other, and neither does it from the helper's own state.
  products.fuseki.brokenTool = "list_routines"
  products.mentat.agent = "noOrganisation"
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await expect(list.getByRole("alert")).toContainText("Access denied. Mentat doesn't let this account use its tools.")
  await expect(list.getByRole("alert")).toContainText("Fuseki couldn't be asked.")
  await expect(rows).toHaveCount(0)
  await expect(window.getByRole("region", { name: "Helper on this computer" })).toContainText(/Disabled.*Unavailable/)
  await window.screenshot({ path: "artifacts/screens/routines-unread.png" })
  products.fuseki.brokenTool = undefined
  products.mentat.agent = "ready"
  await list.getByRole("button", { name: "Retry" }).click()
  await expect(rows).toHaveCount(3)
  await expect(list.getByRole("alert")).toHaveCount(0)

  // Products that never answer are each named, and hold nothing else up.
  const restore = await shorten(app, 15_000)
  products.server.silent = /mcp\./
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await expect(list).toContainText("Checking…")
  await expect(list.getByRole("alert")).toContainText("Mentat didn't answer in time.")
  await expect(list.getByRole("alert")).toContainText("Fuseki didn't answer in time.")
  await window.screenshot({ path: "artifacts/screens/routines-timeout.png" })
  await restore()
  products.server.silent = undefined
  await list.getByRole("button", { name: "Retry" }).click()
  await expect(rows).toHaveCount(3)

  const asked = [products.mentat, products.fuseki].flatMap(({ calls }) => calls.flatMap(({ tool }) => tool ?? []))
  expect(new Set(asked)).toEqual(new Set(["list_portfolios", "list_projects", "list_routines"]))
})
