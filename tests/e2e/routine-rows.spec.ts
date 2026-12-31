import { DESKTOP_2 } from "../fixtures/product-runner.ts"
import { openSite } from "./agent-session.ts"
import { helper, openProduct, openRoutines, productTab, routineList, rowOf } from "./routines.ts"
import { expect, resize, shorten, siteOf, test } from "./workbench.ts"

const NIGHTLY = { name: "Nightly distiller", schedule: "0 2 * * *", timeZone: "Europe/Bucharest", isEnabled: true }

test("#34 a routine's name without any space stays in its column at every width", async ({ products, start }) => {
  products.mentat.routines = [{ ...NIGHTLY, project: "Shop", name: `Averyverylong${"routinename".repeat(12)}` }]
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await openRoutines(window)
  const routine = routineList(window).getByRole("listitem")
  for (const [width, height] of [[1440, 900], [1586, 992], [1920, 1080], [390, 844]] as const) {
    await resize(app, window, width, height)
    const fits = await routine.evaluate(element => {
      const name = element.querySelector("strong")
      // Up to 745 px the state stands below the name, and the button beside it.
      const beside = element.querySelector(innerWidth > 745 ? ".state" : ".run")?.getBoundingClientRect()
      const sheet = element.closest(".setup")
      if (!name || !beside || !sheet) throw new Error("The row isn't complete")
      const text = document.createRange()
      text.selectNodeContents(name)
      return { apart: text.getBoundingClientRect().right <= beside.left, sideways: sheet.scrollWidth > sheet.clientWidth }
    })
    expect([width, fits]).toEqual([width, { apart: true, sideways: false }])
    await window.screenshot({ path: `artifacts/screens/routines-long-${width}.png` })
  }
})

test("whatever a routine waits for, its name can be read and Run now stands beside the tick, at every width", async ({ products, start }) => {
  const at = "2026-12-22T06:00:00Z"
  const current = { startId: "0199f0d0-0000-7000-8000-0000000000d1", kind: "Scheduled", sinceUtc: at, computerName: "DESKTOP-2", startedBy: "other@example.test", waitsFor: null, url: `${products.mentat.product.origin}/dashboard/inbox?item=1` } as const
  products.mentat.routines = [
    { ...NIGHTLY, project: "Shop", name: "Heartbeat", runner: DESKTOP_2, current: { ...current, state: "WaitingForYou" } },
    { ...NIGHTLY, project: "Shop", name: "Nightly linker", runner: DESKTOP_2, current: { ...current, state: "Waiting", waitsFor: { reason: "AgentBusy", name: "Producer" } } },
    { ...NIGHTLY, project: "Shop", runner: { ...DESKTOP_2, computerName: "TradingStation", pausedSinceUtc: at } },
  ]
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  await openSite(products, app, window, "mentat")
  await openRoutines(window)
  const rows = routineList(window).getByRole("listitem")
  await expect(rows).toHaveCount(3)
  for (const [width, height] of [[1440, 900], [480, 844], [390, 844]] as const) {
    await resize(app, window, width, height)
    const seen = await rows.evaluateAll(elements => elements.map(element => {
      const boxOf = (selector: string) => {
        const part = element.querySelector(selector)
        if (!part) throw new Error(`The row has no ${selector}`)
        return part.getBoundingClientRect()
      }
      const [tick, run] = [boxOf(".tick"), boxOf(".run")]
      return { isReadable: boxOf("strong").width >= 120, isBeside: Math.abs(tick.top + tick.bottom - run.top - run.bottom) <= 4 }
    }))
    expect([width, seen]).toEqual([width, Array(3).fill({ isReadable: true, isBeside: true })])
    await window.screenshot({ path: `artifacts/screens/routines-waiting-${width}.png` })
  }
})

test("what waits for the member and what runs stands above the tabs, leads to its row, and the tabs work from the keyboard", async ({ products, start }) => {
  const current = { startId: "0199f0d0-0000-7000-8000-0000000000d1", kind: "Scheduled", sinceUtc: "2026-12-22T06:00:00Z", computerName: "DESKTOP-2", startedBy: "other@example.test", waitsFor: null, url: `${products.mentat.product.origin}/dashboard/inbox?item=1` } as const
  // A project of one product has the name of another.
  products.mentat.routines = [{ ...NIGHTLY, project: "Fuseki", name: "Heartbeat", runner: DESKTOP_2, current: { ...current, state: "Running" } }]
  products.fuseki.routines = [{ ...NIGHTLY, project: "Launch", runner: DESKTOP_2, current: { ...current, state: "WaitingForYou" } }, { ...NIGHTLY, project: "Launch", name: "Weekly linker", isEnabled: false }]
  const { app, window } = await start()
  await window.getByRole("button", { name: "Set up later" }).click()
  for (const product of ["mentat", "fuseki"] as const) await openSite(products, app, window, product)
  await openRoutines(window)
  await expect(routineList(window).getByRole("tab")).toHaveText(["Mentat1 running", "BenevoxSigned out", "Fuseki1 needs you"])
  const news = window.getByRole("region", { name: "Right now" }).getByRole("button")
  await expect(news).toHaveText([/^Nightly distillerFuseki, project LaunchWaiting for you$/, /^HeartbeatMentat, project FusekiRunning on DESKTOP-2 since /])
  await news.first().click()
  await expect(productTab(window, "Fuseki")).toHaveAttribute("aria-selected", "true")
  await expect(rowOf(window, "Fuseki · Launch · Nightly distiller")).toBeFocused()

  await productTab(window, "Fuseki").focus()
  for (const [key, label] of [["ArrowRight", "Mentat"], ["ArrowLeft", "Fuseki"], ["Home", "Mentat"], ["End", "Fuseki"]] as const) {
    await window.keyboard.press(key)
    await expect(productTab(window, label)).toBeFocused()
    await expect(window.getByRole("tabpanel", { name: label })).toBeVisible()
  }
  // The tab stays the member's while they are elsewhere.
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await expect(productTab(window, "Fuseki")).toHaveAttribute("aria-selected", "true")
})

test("#34 #36 Routines lists what the products scheduled, read as the account on each product's tab", async ({ products, start }) => {
  products.mentat.routines = [{ ...NIGHTLY, project: "Shop", runner: DESKTOP_2 }, { ...NIGHTLY, project: "Club", isEnabled: false }]
  products.fuseki.routines = [{ ...NIGHTLY, project: "Launch", name: "Weekly linker", schedule: "0 3 * * 1" }]
  const { app, window } = await start()
  const list = routineList(window)
  await openRoutines(window)
  await expect(list.getByRole("tab")).toHaveText(["MentatSigned out", "BenevoxSigned out", "FusekiSigned out"])
  await expect(list.getByText("Sign in to Mentat to see its routines.")).toBeVisible()
  await expect(list.getByRole("alert")).toHaveCount(0)
  await window.screenshot({ path: "artifacts/screens/routines-signed-out.png" })
  // The way to the sign-in is on the page.
  await products.serve(app, "mentat")
  await list.getByRole("button", { name: "Sign in to Mentat" }).click()
  await expect(window.getByRole("button", { name: "Mentat", exact: true })).toHaveAttribute("aria-pressed", "true")
  // The site is still on its way there, and would lead away from the page that the sign-in below opens.
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Sign in")

  const signIn = async (product: "mentat" | "fuseki" | "benevox") => {
    await window.getByRole("button", { name: "Workspace", exact: true }).click()
    await openSite(products, app, window, product)
    await openRoutines(window)
  }
  await signIn("mentat")
  const rows = list.getByRole("listitem")
  await expect(rows).toHaveCount(2)
  await expect(rows.nth(0)).toContainText(/^Nightly distillerOff here · runs on DESKTOP-2Every day at 02:00, Europe\/BucharestNext /)
  await expect(rows.nth(1)).toContainText(/^Nightly distillerOff/)
  await openProduct(window, "Fuseki")
  await expect(list.getByText("Sign in to Fuseki to see its routines.")).toBeVisible()

  await signIn("fuseki")
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText("Weekly linkerNo computer runs this yetMondays at 03:00, Europe/Bucharest")
  await window.screenshot({ path: "artifacts/screens/routines-rows.png" })

  // One product that refuses takes nothing from the other, and neither does it from the helper's own state.
  products.mentat.agent = "noOrganisation"
  products.fuseki.runner.contract = undefined
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  // A list that was asked for a moment before is read again after half a minute.
  await expect(list).toContainText("Access denied. Mentat doesn't let this account use its routines.", { timeout: 45_000 })
  await expect(list).toContainText("Fuseki's server is older than this Workbench, so its routines can't run here yet.")
  await expect(list.getByRole("tab")).toHaveText(["MentatCouldn’t load", "BenevoxSigned out", "FusekiCouldn’t load"])
  await expect(rows).toHaveCount(0)
  await expect(helper(window)).toContainText(/Disabled.*Unavailable/)
  await window.screenshot({ path: "artifacts/screens/routines-refused.png" })
  products.mentat.agent = "ready"
  products.fuseki.runner.contract = 1
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await expect(rows).toHaveCount(1)
  await openProduct(window, "Mentat")
  await expect(rows).toHaveCount(2)
  await expect(list.getByRole("alert")).toHaveCount(0)

  // Products that never answer are each named, hold nothing else up, and keep the rows they gave before.
  const restore = await shorten(app, 15_000)
  products.server.silent = /routine-runner/
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await expect(list).toContainText("Mentat didn't answer in time.", { timeout: 20_000 })
  await expect(list).toContainText("Fuseki didn't answer in time.")
  await expect(rows).toHaveCount(2)
  await window.screenshot({ path: "artifacts/screens/routines-timeout.png" })
  await restore()
  products.server.silent = undefined
  await list.getByRole("button", { name: "Retry" }).first().click()
  await expect(list.getByRole("tab")).toHaveText(["MentatNone on here", "BenevoxSigned out", "FusekiNone on here"])
  await expect(list.getByRole("alert")).toHaveCount(0)

  // Nobody signed in keeps the rows as well, with the way back beside them.
  products.fuseki.member = "signedOut"
  await products.serve(app, "fuseki")
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await openRoutines(window)
  await openProduct(window, "Fuseki")
  await expect(list.getByText("Sign in to Fuseki to see its routines.")).toBeVisible()
  await expect(rows).toHaveCount(1)

  // One read of each product for the page, and no tool of an agent.
  const asked = [products.mentat, products.fuseki].flatMap(({ calls }) => calls)
  expect(asked.flatMap(({ tool }) => tool ?? [])).toEqual([])
  expect(new Set(asked.filter(({ url }) => url.includes("routine-runner")).map(({ method, url }) => `${method} ${new URL(url).pathname}`)))
    .toEqual(new Set(["GET /business-intelligence/routine-runner/routines", "GET /opportunity-scanner/routine-runner/routines", "GET /projectmanagement/routine-runner/routines"]))
})
