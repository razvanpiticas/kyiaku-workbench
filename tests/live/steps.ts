import type { Browser, ElectronApplication, Page } from "@playwright/test"

import { expect, row, views } from "../e2e/workbench.ts"
import { signInWith, type LiveProduct } from "./accounts.ts"

export const SCREENS = "artifacts/screens/live"

/** The live site inside the app. */
export async function siteOf(app: ElectronApplication, { origin, identity }: LiveProduct): Promise<Page> {
  const find = () => app.context().pages().find(page =>
    page.url().startsWith(`${origin}/`) || page.url().startsWith(`${identity.origin}${identity.path}`))
  await expect.poll(() => find() !== undefined, { timeout: 30_000 }).toBe(true)
  const page = find()
  if (!page) throw new Error("The site has no view")
  return page
}

/** Goes from the tab of a product to its sign-in, the way its public landing page leads there. */
export async function openSignIn(app: ElectronApplication, window: Page, product: LiveProduct): Promise<Page> {
  const tab = window.getByRole("button", { name: product.label, exact: true })
  await tab.click()
  await expect(tab).toHaveClass("out")
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url, { timeout: 45_000 }).toBe(product.landing)
  const site = await siteOf(app, product)
  const name = /^(sign|log) ?in$/i
  await site.getByRole("button", { name }).or(site.getByRole("link", { name })).first().click({ noWaitAfter: true })
  await site.locator("#username").waitFor()
  return site
}

/** Signs in to each product in its own tab, with the email and password that its site asks for. */
export async function signInTo(app: ElectronApplication, window: Page, products: readonly LiveProduct[]): Promise<void> {
  for (const [index, product] of products.entries()) {
    const site = await openSignIn(app, window, product)
    await signInWith(product, site)
    await expect(window.locator(".status .connected")).toHaveText(index === 0 ? "1 product connected" : `${index + 1} products connected`, { timeout: 45_000 })
  }
}

/** Stops and notes every change that a site wants to send to its services. `passes` fits the ones that the test needs. Workbench's own guard uses the step before. */
export async function refuseServiceWrites(app: ElectronApplication, products: readonly LiveProduct[], passes = /^$/): Promise<() => Promise<string[]>> {
  await app.evaluate(({ session }, [partitions, allowed]) => {
    const writes: string[] = []
    Object.assign(globalThis, { writes })
    for (const partition of partitions) {
      session.fromPartition(partition).webRequest.onBeforeSendHeaders(({ method, url }, decide) => {
        const { host, pathname } = new URL(url)
        // A test isn't a visitor of the landing pages, so their counters hear nothing of it.
        if (/(^|\.)(google-analytics|googletagmanager)\.com$/.test(host)) {
          decide({ cancel: true })
          return
        }
        const write = host.startsWith("gateway.") && !["GET", "HEAD", "OPTIONS"].includes(method)
        if (write) writes.push(`${method} ${host}${pathname}`)
        decide({ cancel: write && !new RegExp(allowed).test(`${method} ${host}${pathname}`) })
      })
    }
  }, [products.map(({ id }) => `persist:${id}`), passes.source] as const)
  return () => app.evaluate(() => (globalThis as unknown as { writes: string[] }).writes)
}

/** One picture of the window with the site in its place. Playwright takes them apart. */
export async function picture(browser: Browser, app: ElectronApplication, window: Page, site: Page | undefined, name: string): Promise<void> {
  const place = (await views(app)).find(({ visible }) => visible)?.bounds
  const url = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`
  const shell = url(await window.screenshot())
  const inside = site && place ? url(await site.screenshot()) : undefined
  const { width, height } = await window.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const canvas = await browser.newPage({ viewport: { width, height } })
  await canvas.setContent(`<body style="margin:0"><img src="${shell}" style="position:absolute;width:${width}px;height:${height}px">
    ${inside && place ? `<img src="${inside}" style="position:absolute;left:${place.x}px;top:${place.y}px;width:${place.width}px;height:${place.height}px">` : ""}`)
  await canvas.screenshot({ path: `${SCREENS}/${name}.png` })
  await canvas.close()
}

/** Gives the selected agent its own access to a product, in a browser of its own. Settings has to be open. */
export async function connectAgentTo(browser: Browser, window: Page, product: LiveProduct, opened: () => Promise<string[]>): Promise<void> {
  const before = (await opened()).length
  await expect(row(window, product.id)).toContainText("Disconnected")
  await row(window, product.id).getByRole("button", { name: "Connect" }).click()
  await expect.poll(async () => (await opened()).length, { timeout: 20_000 }).toBe(before + 1)
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto((await opened())[before] ?? "")
  await page.locator("#username").waitFor()
  await signInWith(product, page)
  await page.getByText("You can close this page and return to Workbench.").waitFor()
  await context.close()
  await expect(row(window, product.id)).toContainText(/Ready.*Test/, { timeout: 30_000 })
}
