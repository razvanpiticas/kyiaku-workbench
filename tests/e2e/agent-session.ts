import type { ElectronApplication, Page } from "@playwright/test"

import type { Computer, FakeAgent, ToolReply } from "../fixtures/computer.ts"
import type { ProductRealm } from "../fixtures/product-realm.ts"
import { CLAUDE_VERSION, CODEX_VERSION } from "../fixtures/publishers.ts"
import { answerFromBrowser } from "./access.ts"
import { expect, recordBrowser, row, screen, siteOf, views, type Products, type Workbench } from "./workbench.ts"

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

/** Installs an agent and lets the member connect it to the products a test names. `program` says what it is beside the fake one. */
export async function connectAgent(
  { computer, products, start }: { computer: Computer, products: Products, start: () => Promise<Workbench> },
  agent: TestAgent, connected: readonly ("mentat" | "fuseki")[], program: Partial<FakeAgent> = {},
): Promise<Workbench> {
  await computer.install(agent.command, { version: agent.version, signedIn: true, ...program })
  const workbench = await start()
  const { app, window } = workbench
  await products.serveAgents(app)
  const opened = await recordBrowser(app)
  await window.getByRole("radio", { name: agent.name }).click()
  await window.getByRole("button", { name: "Set up later" }).click()
  await window.getByRole("button", { name: "Settings" }).click()
  for (const product of connected) {
    // Only a product whose site the member uses offers Connect.
    await window.getByRole("button", { name: "Workspace", exact: true }).click()
    await openSite(products, app, window, product)
    await window.getByRole("button", { name: "Settings" }).click()
    const before = (await opened()).length
    await row(window, product).getByRole("button", { name: "Connect" }).click()
    await expect.poll(async () => (await opened()).length).toBe(before + 1)
    await answerFromBrowser((await opened())[before] ?? "")
    await expect(row(window, product)).toContainText(/Ready.*Test/)
  }
  await expect(window.getByRole("button", { name: "Continue" })).toBeEnabled()
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, `${agent.name} terminal`)).toContainText(program.interactive ? "❯" : "> ")
  return workbench
}

/** Signs the member in to a fake product and waits for its page. */
export async function openSite(products: Products, app: ElectronApplication, window: Page, product: ProductId): Promise<void> {
  products[product].member = "member"
  await products.serve(app, product)
  const { label } = products[product].product
  const tab = window.getByRole("button", { name: label, exact: true })
  await tab.click()
  await expect(tab).toHaveAttribute("aria-pressed", "true")
  // It has its colours once the product confirmed the member.
  await expect(tab).not.toHaveClass("out")
  await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toContain(products[product].product.origin)
}

/** Signs the member in the long way, from the landing page that a tab without a sign-in shows. */
export async function signInFromLanding(app: ElectronApplication, realm: ProductRealm): Promise<void> {
  for (const [page, control] of [["Public page", "signIn"], ["Sign in", "continue"]] as const) {
    await expect.poll(() => siteOf(app, realm)?.getByRole("heading").textContent()).toBe(page)
    await siteOf(app, realm)?.evaluate(id => document.getElementById(id)?.click(), control)
  }
}
