import type { WorkbenchBridge } from "@workbench/contracts"

import { signInFromLanding } from "./agent-session.ts"
import { expect, shorten, siteOf, test, views } from "./workbench.ts"

const INTERRUPTED = "The connection was interrupted. Try loading the page again."

test("#29 an interrupted site explains itself and reloads, while the console and other tabs stay usable", async ({ products, start }) => {
  products.mentat.member = products.fuseki.member = "member"
  const { app, window } = await start()
  await products.serve(app, "mentat", "fuseki")
  products.server.silent = /fuseki\.dev\/dashboard/
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Fuseki", exact: true }).click()
  await expect(window.getByText("Loading Fuseki…")).toBeVisible()
  await window.screenshot({ path: "artifacts/screens/reload-loading.png" })
  await products.cut(app, "fuseki")
  products.server.silent = undefined
  await window.getByRole("button", { name: "Reload website" }).click()
  await expect(window.getByRole("heading", { name: "Couldn’t load Fuseki" })).toBeVisible()
  await expect(window.getByText(INTERRUPTED)).toBeVisible()
  await window.screenshot({ path: "artifacts/screens/reload-failed.png" })
  expect((await views(app)).filter(({ visible }) => visible)).toEqual([])

  // The console and another product don't depend on it.
  await expect(window.getByRole("button", { name: "Agents and tools" })).toBeEnabled()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toBe("https://mentat.business/dashboard")
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
  await window.getByRole("button", { name: "Fuseki", exact: true }).click()
  await expect(window.getByText(INTERRUPTED)).toBeVisible()

  await products.serve(app, "fuseki")
  await window.getByRole("button", { name: "Reload", exact: true }).click()
  await expect(window.getByText(INTERRUPTED)).toBeHidden()
  await expect.poll(() => siteOf(app, products.fuseki)?.getByRole("heading").textContent()).toBe("Product page")
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 2 of 3 sites")
})

test("#29 a page that was interrupted on the way opens again at its own address", async ({ products, start }) => {
  products.fuseki.member = "member"
  products.fuseki.page = "<h1>Product page</h1><a href='/dashboard/items/FUS-1'>Item</a>"
  const { app, window } = await start()
  await products.serve(app, "fuseki")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Fuseki", exact: true }).click()
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
  await products.cut(app, "fuseki")
  await siteOf(app, products.fuseki)?.evaluate(() => document.querySelector("a")?.click())
  await expect(window.getByText(INTERRUPTED)).toBeVisible()
  await products.serve(app, "fuseki")
  await window.getByRole("button", { name: "Reload", exact: true }).click()
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)).toMatchObject({ visible: true, url: "https://fuseki.dev/dashboard/items/FUS-1" })

  // A page whose program ended is gone too. Every page of the site ends, so the one on screen is among them.
  // The system ends the program, because Electron's own crash of a renderer did nothing in GitHub's Linux container.
  const programs = await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(each => each.getURL().startsWith("https://fuseki")).map(each => each.getOSProcessId()))
  expect(programs).not.toHaveLength(0)
  for (const program of new Set(programs)) process.kill(program, "SIGKILL")
  await expect(window.getByText(INTERRUPTED)).toBeVisible()
  await window.getByRole("button", { name: "Reload", exact: true }).click()
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)).toMatchObject({ visible: true, url: "https://fuseki.dev/dashboard/items/FUS-1" })
})

test("#29 a page that never answers counts as interrupted after half a minute", async ({ products, start }) => {
  products.benevox.member = "member"
  const { app, window } = await start()
  await products.serve(app, "benevox")
  products.server.silent = /benevox\.dev\/dashboard/
  const restore = await shorten(app, 30_000)
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Benevox", exact: true }).click()
  await expect(window.getByText("Loading Benevox…")).toBeVisible()
  await expect(window.getByText(INTERRUPTED)).toBeVisible()
  await restore()
  products.server.silent = undefined
  await window.getByRole("button", { name: "Reload", exact: true }).click()
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
})

test("a download leaves the page that offered it", async ({ products, start }) => {
  products.fuseki.member = "member"
  products.fuseki.page = "<h1>Product page</h1><a href='/dashboard/export'>Export</a>"
  const { app, window } = await start()
  await products.serve(app, "fuseki")
  await app.evaluate(({ session }) => {
    session.fromPartition("persist:fuseki").on("will-download", event => {
      event.preventDefault()
      Object.assign(globalThis, { downloaded: true })
    })
  })
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Fuseki", exact: true }).click()
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
  await window.evaluate(() => {
    const loads: string[] = []
    Object.assign(globalThis, { loads })
    const { workbench } = globalThis as unknown as { workbench: WorkbenchBridge }
    // Other news of the site, such as its account, comes with the same state again.
    workbench.subscribe(event => {
      const load = event.type === "sites" ? event.tabs.find(({ product }) => product === "fuseki")?.load ?? "" : undefined
      if (load !== undefined && load !== loads.at(-1)) loads.push(load)
    })
  })
  const loads = () => window.evaluate(() => (globalThis as unknown as { loads: string[] }).loads)
  // A new listener first hears how things stand, which can take longer than the download.
  await expect.poll(loads).toEqual(["ready"])
  await siteOf(app, products.fuseki)?.evaluate(() => document.querySelector("a")?.click())
  await expect.poll(() => app.evaluate(() => "downloaded" in globalThis)).toBe(true)
  await expect.poll(loads).toEqual(["ready", "loading", "ready"])
  // Whatever the page loads into itself later says nothing about the download any more.
  await siteOf(app, products.fuseki)?.evaluate(() => new Promise(resolve => {
    const frame = document.createElement("iframe")
    frame.addEventListener("load", resolve)
    frame.src = "/dashboard/part"
    document.body.append(frame)
  }))
  await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents().some(contents => contents.isLoading()))).toBe(false)
  expect(await loads()).toEqual(["ready", "loading", "ready"])
  expect((await views(app)).find(({ visible }) => visible)).toMatchObject({ visible: true, url: "https://fuseki.dev/dashboard" })
})

test("#12 #29 a site that answers with a server error signs nobody in, and comes back with Reload", async ({ computer, products, start }) => {
  products.mentat.broken = /./
  const { app, window } = await start()
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  const failed = window.getByRole("heading", { name: "Couldn’t load Mentat" })
  await expect(failed).toBeVisible()
  expect((await views(app)).filter(({ visible }) => visible)).toEqual([])
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 0 of 3 sites")
  expect(await computer.settings()).toMatchObject({ products: [] })
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(window.getByRole("button", { name: "Sign in to Mentat" })).toBeVisible()
  await window.getByRole("button", { name: "Workspace", exact: true }).click()

  products.mentat.broken = undefined
  await window.getByRole("button", { name: "Reload", exact: true }).click()
  await signInFromLanding(app, products.mentat)
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")

  // The same answer later takes the page away, but not the product.
  products.mentat.broken = /mentat\.business\/dashboard/
  await window.getByRole("button", { name: "Reload website" }).click()
  await expect(failed).toBeVisible()
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
  products.mentat.broken = undefined
  await window.getByRole("button", { name: "Reload", exact: true }).click()
  await expect(failed).toBeHidden()
  await expect.poll(async () => (await views(app)).some(({ visible }) => visible)).toBe(true)
  await expect.poll(() => siteOf(app, products.mentat)?.getByRole("heading").textContent()).toBe("Product page")
})

test("#29 Reload website starts a sign-in over after a refused password", async ({ products, start }) => {
  const { app, window } = await start()
  await products.serve(app, "mentat")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Mentat", exact: true }).click()
  const heading = () => siteOf(app, products.mentat)?.getByRole("heading").textContent()
  await expect.poll(heading).toBe("Public page")
  await siteOf(app, products.mentat)?.evaluate(() => document.getElementById("signIn")?.click())
  await expect.poll(heading).toBe("Sign in")
  await siteOf(app, products.mentat)?.evaluate(() => document.getElementById("wrong")?.click())
  await expect.poll(heading).toBe("Invalid password")
  await window.getByRole("button", { name: "Reload website" }).click()
  await expect.poll(heading).toBe("Sign in")
  await expect.poll(async () => (await views(app)).some(({ visible }) => visible)).toBe(true)
  expect(products.mentat.calls.filter(({ url }) => url.endsWith("/authenticate"))).toHaveLength(1)
})

test("#29 a page that stays broken leads back to the product's home page", async ({ products, start }) => {
  products.fuseki.member = "member"
  products.fuseki.page = "<h1>Product page</h1><a href='/dashboard/items/FUS-1'>Item</a>"
  products.fuseki.broken = /items/
  products.fuseki.brokenStatus = 500
  const { app, window } = await start()
  await products.serve(app, "fuseki")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Fuseki", exact: true }).click()
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
  await siteOf(app, products.fuseki)?.evaluate(() => document.querySelector("a")?.click())
  const failed = window.getByRole("heading", { name: "Couldn’t load Fuseki" })
  await expect(failed).toBeVisible()
  await expect(window.getByText("Fuseki answered with error 500. Try loading the page again.")).toBeVisible()
  const asked = () => products.fuseki.calls.filter(({ url }) => url.endsWith("/items/FUS-1")).length
  await window.getByRole("button", { name: "Reload", exact: true }).click()
  await expect.poll(asked).toBe(2)
  await expect(failed).toBeVisible()
  await window.screenshot({ path: "artifacts/screens/reload-home.png" })

  await window.getByRole("button", { name: "Go to home page" }).click()
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)).toMatchObject({ visible: true, url: "https://fuseki.dev/dashboard" })
  await expect(failed).toBeHidden()
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
  expect(asked()).toBe(2)

  // With the home page broken too, it would only repeat Reload.
  products.fuseki.broken = /dashboard/
  await window.getByRole("button", { name: "Reload website" }).click()
  await expect(failed).toBeVisible()
  await expect(window.getByRole("button", { name: "Go to home page" })).toHaveCount(0)
})

for (const [where, broken, after] of [["the first page", /\/dashboard/, "Public page"], ["the way to the sign-in", /\/login/, "Sign in"]] as const) {
  test(`#12 #29 an error on ${where} is named to somebody who never signed in, and Reload goes on`, async ({ computer, products, start }) => {
    products.mentat.broken = broken
    products.mentat.brokenStatus = 429
    const { app, window } = await start()
    await products.serve(app, "mentat")
    await window.getByRole("button", { name: "Set up later" }).click()
    const heading = () => siteOf(app, products.mentat)?.getByRole("heading").textContent()
    await expect.poll(heading).toBe("Public page")
    await siteOf(app, products.mentat)?.evaluate(() => document.getElementById("signIn")?.click())
    await expect(window.getByRole("heading", { name: "Couldn’t load Mentat" })).toBeVisible()
    await expect(window.getByText("Mentat answered with error 429. Try loading the page again.")).toBeVisible()
    await window.screenshot({ path: "artifacts/screens/reload-refused-first-page.png" })
    expect((await views(app)).filter(({ visible }) => visible)).toEqual([])
    expect(await computer.settings()).toMatchObject({ products: [] })

    products.mentat.broken = undefined
    await window.getByRole("button", { name: "Reload", exact: true }).click()
    await expect.poll(heading).toBe(after)
    if (after === "Public page") await signInFromLanding(app, products.mentat)
    else await siteOf(app, products.mentat)?.evaluate(() => document.getElementById("continue")?.click())
    await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
  })
}

test("#28 an error page that the site shows a signed-in member stays on screen", async ({ products, start }) => {
  products.fuseki.member = "member"
  products.fuseki.page = "<h1>Product page</h1><a href='/dashboard/items/FUS-1'>Item</a>"
  products.fuseki.broken = /items/
  products.fuseki.brokenStatus = 404
  const { app, window } = await start()
  await products.serve(app, "fuseki")
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Fuseki", exact: true }).click()
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
  await siteOf(app, products.fuseki)?.evaluate(() => document.querySelector("a")?.click())
  await expect.poll(() => siteOf(app, products.fuseki)?.getByRole("heading").textContent()).toBe("Error 404")
  await expect.poll(async () => (await views(app)).some(({ visible }) => visible)).toBe(true)
  await expect(window.locator(".status .connected")).toHaveText("Signed in to 1 of 3 sites")
})
