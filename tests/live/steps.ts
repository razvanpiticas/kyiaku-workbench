import type { Browser, ElectronApplication, Page } from "@playwright/test"

import { dataOf, textOf } from "../e2e/agent-session.ts"
import { expect, views } from "../e2e/workbench.ts"
import type { ToolReply } from "../fixtures/computer.ts"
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

/** Answers a site's question about cookies with no, because it lies over the controls below. Not every site asks. */
export async function refuseCookies(site: Page): Promise<void> {
  const refuse = site.getByRole("button", { name: "Reject all" })
  if (await refuse.waitFor({ timeout: 5000 }).then(() => true, () => false)) await refuse.click()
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

/** Uses one tool of the running agent, named as `Computer.ask` takes it. */
export type Ask = (tool: string, input?: object) => Promise<ToolReply>

interface Project { readonly id: string, readonly name: string }
interface Listing { readonly sources: readonly { readonly product: string, readonly outcome: string, readonly projects?: readonly Project[] }[] }
interface Kind { readonly definitionId: string, readonly code: string, readonly storage: string }
export interface Entry { readonly id: string, readonly title: string, readonly webUrl: string, readonly canvasVersion: number }

/** What a product's own tool answered. It rejects with the product's words when the product refused. */
export async function answerOf<T>(reply: Promise<ToolReply>): Promise<T> {
  const answer = await reply
  if (answer.isError || answer.failed !== undefined) throw new Error(`The product refused: ${textOf(answer).slice(0, 500)}`)
  return dataOf<T>(answer)
}

/** Everything that the live tests make in Mentat carries this in its name. */
const OWN = "KWB-5 test"

/** A project of the test login's own organisation that an earlier run of these tests made, or a new one. Mentat deletes no project. */
export async function mentatProject(ask: Ask, note: (type: string, description: string) => void, name = `${OWN} project`): Promise<Project> {
  const { sources } = await answerOf<Listing>(ask("list_sources", { search: name }))
  const known = sources.find(({ product }) => product === "Mentat")?.projects?.find(project => project.name === name)
  if (known) return known
  const { items: [portfolio] } = await answerOf<{ items: readonly { readonly id: string }[] }>(ask("mentat_list_portfolios", { request: {} }))
  if (!portfolio) throw new Error("The test organisation has no portfolio")
  const created = await answerOf<{ readonly id?: string, readonly project?: { readonly id: string } }>(ask("mentat_create_project", {
    request: { portfolioId: portfolio.id, name, timeZone: "Europe/Bucharest", isExistingBusiness: false },
  }))
  const id = created.id ?? created.project?.id
  if (id === undefined) throw new Error("Mentat didn't name the new project")
  note("created in Mentat", `project ${name}`)
  return { id, name }
}

/** Writes an entry of its own into such a project. */
export async function mentatEntry(ask: Ask, project: Project, title: string): Promise<Entry> {
  const read = await answerOf<{ readonly canvasVersion: number, readonly block: { readonly id: string, readonly kinds: readonly Kind[] } }>(
    ask("mentat_get_block", { request: { projectId: project.id, blockCode: "CH" } }))
  const kind = read.block.kinds.find(({ storage }) => storage === "FreeForm") ?? read.block.kinds[0]
  if (!kind) throw new Error("The block takes no entry")
  return answerOf<Entry>(ask("mentat_add_entry", {
    request: { projectId: project.id, canvasVersion: read.canvasVersion, blockId: read.block.id, kindDefinitionId: kind.definitionId, title, body: "Written by a Workbench test.", status: "Unknown" },
  }))
}
