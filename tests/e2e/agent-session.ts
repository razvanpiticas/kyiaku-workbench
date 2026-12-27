import type { ElectronApplication, Page } from "@playwright/test"

import type { Computer, FakeAgent, ToolReply } from "../fixtures/computer.ts"
import type { ProductRealm } from "../fixtures/product-realm.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"
import { expect, openSettings, screen, siteOf, views, type Products, type Workbench } from "./workbench.ts"

export const AGENTS = [
  { command: "claude", name: "Claude Code", version: CLAUDE_VERSION },
  { command: "codex", name: "Codex", version: CODEX_VERSION },
] as const
export type TestAgent = (typeof AGENTS)[number]

type ProductId = "mentat" | "fuseki" | "benevox"

/** The answer as data. Every tool of a session answers one JSON text, unless it refused. */
export function dataOf<T>({ content, failed }: ToolReply): T {
  if (failed !== undefined) throw new Error(failed)
  return JSON.parse(content?.[0]?.text ?? "") as T
}

export const textOf = ({ content, failed }: ToolReply): string => content?.map(({ text }) => text).join("\n") ?? failed ?? ""

/** Installs an agent, signs the member in to the products a test names and opens a session. `program` says what the agent is beside the fake one. */
export async function connectAgent(
  { computer, products, start }: { computer: Computer, products: Products, start: () => Promise<Workbench> },
  agent: TestAgent, signedIn: readonly ProductId[], program: Partial<FakeAgent> = {},
): Promise<Workbench> {
  await computer.install(agent.command, { version: agent.version, signedIn: true, ...program })
  const workbench = await start()
  const { app, window } = workbench
  await products.serveTools(app)
  await window.getByRole("radio", { name: agent.name }).click()
  await window.getByRole("button", { name: "Set up later" }).click()
  for (const product of signedIn) await openSite(products, app, window, product)
  await openSettings(window)
  await expect(window.getByRole("button", { name: "Continue" })).toBeEnabled()
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, `${agent.name} terminal`)).toContainText(program.interactive || program.takesRequests ? "❯" : "> ")
  return workbench
}

/** Signs the member in to a fake product and waits for its page. */
export async function openSite(products: Products, app: ElectronApplication, window: Page, product: ProductId): Promise<void> {
  products[product].member = "member"
  await products.serve(app, product)
  const { label } = products[product].product
  const tab = window.getByRole("button", { name: label, exact: true })
  // Its tab may show the public page already, or that nothing answered there. Like the button in Settings, this goes past both.
  await window.evaluate(id => self.workbench.signIn(id), product)
  await expect(tab).toHaveAttribute("aria-pressed", "true")
  // It has its colours once the product confirmed the member.
  await expect(tab).not.toHaveClass("out")
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toContain(products[product].product.origin)
}

/** Signs the member in the long way, from the landing page that a tab without a sign-in shows. */
export async function signInFromLanding(app: ElectronApplication, realm: ProductRealm): Promise<void> {
  await press(app, realm, "Public page", "signIn")
  await signInOnItsPage(app, realm)
}

/** Signs the member in on the sign-in page that the tab shows. */
export function signInOnItsPage(app: ElectronApplication, realm: ProductRealm): Promise<void> {
  return press(app, realm, "Sign in", "continue")
}

async function press(app: ElectronApplication, realm: ProductRealm, page: string, control: string): Promise<void> {
  await expect.poll(() => siteOf(app, realm)?.getByRole("heading").textContent()).toBe(page)
  await siteOf(app, realm)?.evaluate(id => document.getElementById(id)?.click(), control)
}

/** A click of the member, which doesn't come from Workbench. */
export const memberClicks = (app: ElectronApplication, site: Page, id: string) => site.evaluate(name => {
  const { x, y, width, height } = document.getElementById(name)?.getBoundingClientRect() ?? new DOMRect()
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}, id).then(point => app.evaluate(({ webContents }, { origin, ...at }) => {
  const contents = webContents.getAllWebContents().find(candidate => candidate.getURL().startsWith(origin))
  for (const type of ["mouseDown", "mouseUp"] as const) contents?.sendInputEvent({ type, ...at, button: "left", clickCount: 1 })
}, { ...point, origin: new URL(site.url()).origin }))
