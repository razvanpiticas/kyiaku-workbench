import type { Browser, ElectronApplication, Page } from "@playwright/test"

import { expect, row, views } from "../e2e/workbench.ts"
import { LIVE_PRODUCTS, signInWith, type LiveProduct } from "./accounts.ts"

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

/** Stops and notes every request to the products' services that isn't a read. `passes` names one that the site can't do without. Workbench's own guard uses the step before. */
export async function refuseWrites(app: ElectronApplication, passes = ""): Promise<() => Promise<string[]>> {
  await app.evaluate(({ session }, [partitions, allowed]) => {
    const writes: string[] = []
    Object.assign(globalThis, { writes })
    for (const partition of partitions) {
      session.fromPartition(partition).webRequest.onBeforeSendHeaders(({ method, url }, decide) => {
        const { host, pathname } = new URL(url)
        const write = host.startsWith("gateway.") && !["GET", "HEAD", "OPTIONS"].includes(method)
        if (write) writes.push(`${method} ${host}${pathname}`)
        decide({ cancel: write && `${method} ${host}${pathname}` !== allowed })
      })
    }
  }, [LIVE_PRODUCTS.map(({ id }) => `persist:${id}`), passes] as const)
  return () => app.evaluate(() => (globalThis as unknown as { writes: string[] }).writes)
}
