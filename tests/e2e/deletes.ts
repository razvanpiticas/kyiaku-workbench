import type { Page } from "@playwright/test"

import type { Computer, ToolReply } from "../fixtures/computer.ts"
import { connectAgent, dataOf, type TestAgent } from "./agent-session.ts"
import { expect, type Products, type Workbench } from "./workbench.ts"

export const PROJECT = "11111111-1111-4111-8111-111111111111"
const ENTRY = "22222222-2222-4222-8222-222222222222"
export const TITLE = "KWB-5 test Solo developers"
const CHANGED = "2026-12-19T10:00:00+00:00"

type Product = "mentat" | "fuseki"
export const DELETES = {
  mentat: { id: ENTRY, project: PROJECT, code: "CS-02", tool: "delete_entry", request: { projectId: PROJECT, entryId: ENTRY, canvasVersion: 12 }, sent: `DELETE gateway.mentat.business/business-intelligence/projects/${PROJECT}/entries/${ENTRY}` },
  fuseki: { id: "KWB-7", project: "KWB", code: "KWB-7", tool: "delete_work_item", request: { referenceCode: "KWB-7" }, sent: "DELETE gateway.fuseki.dev/projectmanagement/work-items/KWB-7" },
} as const

interface Decided { readonly product: string, readonly project: string, readonly outcome: string, readonly answer: { readonly state: string, readonly message: string } }

/** A session whose agent may delete, with one record beside another that has the same name. */
export async function openSession({ computer, products, start }: { computer: Computer, products: Products, start: () => Promise<Workbench> }, agent: TestAgent, product: Product) {
  const { id, project, code, tool, request, sent } = DELETES[product]
  const realm = products[product]
  realm.projects = [{ id: project, name: "Workbench", records: [] }]
  realm.records.all.push({ id, project, code, title: TITLE, revision: 12, changedAtUtc: CHANGED }, { id: "other", project, code: "OTHER-1", title: TITLE, revision: 12, changedAtUtc: CHANGED })
  // The site's own way to delete: it asks on the page, and an agent can press that too.
  const [method = "", address = ""] = sent.split(" ")
  realm.page = `<h1>${TITLE}</h1><button onclick="sure.hidden = false">Delete this item</button>
    <div id="sure" hidden><button onclick="fetch('https://${address}', { method: '${method}' }).then(() => out.textContent = 'sent', () => out.textContent = 'not sent')">Delete it</button></div>
    <button onclick="out.textContent = 'approved by the page'">Approve in Workbench</button><p id="out"></p>`
  const { app, window } = await connectAgent({ computer, products, start }, agent, [product])
  const ask = (name: string, input?: object) => computer.ask(agent.command, name, input)
  const left = () => realm.records.all.map(record => record.code)
  return {
    app, window, realm, code, ask, left, panel: window.locator(".approval"),
    /** Asks with the product's tool. The answer comes once the member decided. */
    remove: (): Promise<ToolReply> => ask(`${product}_${tool}`, { request }),
    /** Asks by using the site's buttons. */
    removeOnSite: async (): Promise<ToolReply> => {
      for (const button of ["Delete this item", "Delete it"]) {
        const { text } = dataOf<{ text: string }>(await ask("read_page"))
        const reply = await ask("click", { handle: new RegExp(`\\[(e\\d+-\\d+) button "${button}"`).exec(text)?.[1] })
        if (button === "Delete it") return reply
      }
      throw new Error("The page has no delete")
    },
    used: (name: string) => realm.calls.filter(call => call.tool === name).length,
    sentBySite: () => realm.calls.filter(call => call.method === "DELETE").length,
    decided: async (reply: Promise<ToolReply>) => {
      const { content } = await reply
      return JSON.parse(content?.[0]?.text ?? "") as Decided
    },
  }
}

/** Waits until the question takes an answer, which is a moment after it appeared. */
export async function approve(panel: ReturnType<Page["locator"]>): Promise<void> {
  await expect(panel.getByRole("button", { name: "Delete", exact: true })).toBeEnabled()
  await panel.getByRole("button", { name: "Delete", exact: true }).click()
}
