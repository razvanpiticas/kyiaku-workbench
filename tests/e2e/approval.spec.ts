import { readFile } from "node:fs/promises"
import { join } from "node:path"

import type { ElectronApplication, Page } from "@playwright/test"

import type { Computer, ToolReply } from "../fixtures/computer.ts"
import { AGENTS, connectAgent, dataOf, textOf, type TestAgent } from "./agent-session.ts"
import { expect, leave, pressTwice, screen, siteOf, test, views, type Products, type Workbench } from "./workbench.ts"

test.skip(process.platform === "linux", "The container has no keyring, so an agent has no access to delete with.")

const PROJECT = "11111111-1111-4111-8111-111111111111"
const ENTRY = "22222222-2222-4222-8222-222222222222"
const TITLE = "KWB-5 test Solo developers"
const CHANGED = "2026-12-19T10:00:00+00:00"
const [CLAUDE, CODEX] = AGENTS

type Product = "mentat" | "fuseki"
const DELETES = {
  mentat: { id: ENTRY, project: PROJECT, code: "CS-02", tool: "delete_entry", request: { projectId: PROJECT, entryId: ENTRY, canvasVersion: 12 }, sent: `DELETE gateway.mentat.business/business-intelligence/projects/${PROJECT}/entries/${ENTRY}` },
  fuseki: { id: "KWB-7", project: "KWB", code: "KWB-7", tool: "delete_work_item", request: { referenceCode: "KWB-7" }, sent: "DELETE gateway.fuseki.dev/projectmanagement/work-items/KWB-7" },
} as const

interface Decided { readonly product: string, readonly project: string, readonly outcome: string, readonly answer: { readonly state: string, readonly message: string } }

/** A session whose agent may delete, with one record beside another that has the same name. */
async function openSession({ computer, products, start }: { computer: Computer, products: Products, start: () => Promise<Workbench> }, agent: TestAgent, product: Product) {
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
async function approve(panel: ReturnType<Page["locator"]>): Promise<void> {
  await expect(panel.getByRole("button", { name: "Delete", exact: true })).toBeEnabled()
  await panel.getByRole("button", { name: "Delete", exact: true }).click()
}

const resize = (app: ElectronApplication, width: number, height: number) =>
  app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height), { width, height })

for (const [agent, product] of [[CLAUDE, "mentat"], [CODEX, "fuseki"]] as const) {
  test(`#31 #32 ${agent.name} asks to delete with a tool of ${product}: declined it stays, approved it is gone once`, async ({ computer, products, start }) => {
    const { app, window, panel, realm, code, remove, left, used, decided } = await openSession({ computer, products, start }, agent, product)
    await resize(app, 1440, 900)
    const { label } = realm.product
    const tools = (await computer.ask(agent.command)).tools?.map(({ name }) => name) ?? []
    expect(tools).toContain(`${product}_${DELETES[product].tool}`)

    const first = remove()
    await expect(panel.getByRole("heading")).toHaveText(`Delete “${TITLE}”?`)
    await expect(panel).toContainText(`${label} / Workbench · ${code} · ${product === "mentat" ? "Revision 12" : "Revision of "}`)
    await expect(panel).toContainText("agent@example.test")
    await expect(panel).toContainText(product === "mentat"
      ? "This can’t be undone. Its hypotheses, contradictions, risks, connections and files go with it, and experiments left testing nothing."
      : "It can be restored in Fuseki.")
    await expect(window.locator(".status")).toContainText("Awaiting approval")
    await expect(panel.getByRole("button", { name: "Delete", exact: true })).toBeEnabled()
    await window.screenshot({ path: `artifacts/screens/approval-${product}-waiting.png` })
    await panel.getByRole("button", { name: "Cancel" }).click()
    expect(await decided(first)).toMatchObject({ product: label, project: "Workbench", outcome: "refused", answer: { state: "cancelled" } })
    await expect(panel.getByRole("heading")).toHaveText("Cancelled")
    await expect(panel).toContainText(`“${TITLE}” is unchanged.`)
    await expect(window.locator(".status")).toContainText(`${agent.name} ready`)
    await window.screenshot({ path: `artifacts/screens/approval-${product}-cancelled.png` })
    expect(left()).toEqual([code, "OTHER-1"])
    expect(used(DELETES[product].tool)).toBe(0)

    // The refusal carries nothing over. A second request needs an answer of its own.
    const second = remove()
    await expect(panel.getByRole("heading")).toHaveText(`Delete “${TITLE}”?`)
    const confirm = panel.getByRole("button", { name: "Delete", exact: true })
    await expect(confirm).toBeEnabled()
    await pressTwice(window, confirm)
    expect(await decided(second)).toMatchObject({ outcome: "answered", answer: { state: "deleted" } })
    await expect(panel.getByRole("heading")).toHaveText("Deleted")
    await expect(panel).toContainText(`${label} confirmed that “${TITLE}” is deleted.`)
    await window.screenshot({ path: `artifacts/screens/approval-${product}-deleted.png` })
    expect(left()).toEqual(["OTHER-1"])
    expect(used(DELETES[product].tool)).toBe(1)
    expect(realm.records.keys).toMatchObject([{ outcome: "Completed", deleted: [DELETES[product].id] }])
    await panel.getByRole("button", { name: "Close" }).click()
    await expect(panel).toHaveCount(0)
    // The keyboard is back in the terminal.
    await window.keyboard.type("hello\r")
    await expect(screen(window, `${agent.name} terminal`)).toContainText("you said hello")
  })

  test(`#31 #32 ${agent.name} presses Delete on the site of ${product}: the site's request never leaves, and only the member's answer deletes`, async ({ computer, products, start }) => {
    const { app, window, panel, realm, code, removeOnSite, left, used, sentBySite, ask } = await openSession({ computer, products, start }, agent, product)
    const asked = await removeOnSite()
    expect(asked.isError).toBe(true)
    expect(textOf(asked)).toBe(`Workbench stopped the site's request to delete ${DELETES[product].id} and asked the member about “${TITLE}” in its console. Nothing is deleted yet. Read the page again after the member decided.`)
    await expect(panel.getByRole("heading")).toHaveText(`Delete “${TITLE}”?`)
    await window.screenshot({ path: `artifacts/screens/approval-${product}-site.png` })
    await panel.getByRole("button", { name: "Cancel" }).click()
    await expect(panel.getByRole("heading")).toHaveText("Cancelled")
    expect(left()).toContain(code)

    await removeOnSite()
    const site = siteOf(app, realm)
    await expect(site?.locator("#out") ?? window.locator("#none")).toHaveText("not sent")
    realm.page = "<h1>This record is gone</h1>"
    await approve(panel)
    await expect(panel.getByRole("heading")).toHaveText("Deleted")
    expect(left()).toEqual(["OTHER-1"])
    expect([used(DELETES[product].tool), sentBySite()]).toEqual([1, 0])
    // The page that still showed the record loads again.
    await expect(site?.getByRole("heading") ?? window.locator("#none")).toHaveText("This record is gone")
    expect(dataOf<{ text: string }>(await ask("read_page")).text).toContain("This record is gone")
  })
}

test("#31 nothing but the member's answer in the console approves: no text, key, tool call or page", async ({ computer, products, start }) => {
  const { window, panel, remove, left, used, ask } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  const terminal = window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox")
  await terminal.focus()
  const waiting = remove()
  await expect(panel.getByRole("heading")).toContainText("Delete “")
  // The question didn't take the keyboard, so the member's typing goes on, and none of it answers.
  await window.keyboard.type("yes Delete approve\r")
  for (const key of ["Enter", "Tab", "Enter", "Space"]) await window.keyboard.press(key)
  await expect(screen(window, "Claude Code terminal")).toContainText("you said yes Delete approve")
  const { text } = dataOf<{ text: string }>(await ask("read_page"))
  await ask("click", { handle: /\[(e\d+-\d+) button "Approve in Workbench"/.exec(text)?.[1] })
  expect(dataOf<{ text: string }>(await ask("read_page")).text).toContain("approved by the page")
  for (const [tool, input] of [["decide", { choice: "approve" }], ["approve", {}], ["mentat_delete_entry", { request: { ...DELETES.mentat.request, approvedInInboxItemId: PROJECT } }], ["mentat_delete_entry", { request: DELETES.mentat.request, approved: true }]] as const) {
    expect((await ask(tool, input)).isError).toBe(true)
  }
  // A second delete has to wait for the first.
  expect(textOf(await remove())).toContain("Another delete is waiting in the Workbench console.")
  await expect(panel.getByRole("heading")).toContainText("Delete “")
  expect([left().length, used("delete_entry")]).toEqual([2, 0])

  // F6 brings the keyboard there, and Escape closes the question without leaving anything behind.
  await terminal.focus()
  await window.keyboard.press("F6")
  await expect(panel).toBeFocused()
  await window.keyboard.press("Escape")
  expect((await waiting).isError).toBe(true)
  await expect(panel.getByRole("heading")).toHaveText("Cancelled")
  await window.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await expect(terminal).toBeFocused()
  expect([left().length, used("delete_entry")]).toEqual([2, 0])
})

test("#31 a click that was meant for the terminal approves nothing, and the keyboard alone can decide", async ({ computer, products, start }) => {
  const { window, panel, remove, left } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  const waiting = remove()
  await expect(panel).toBeVisible()
  await expect(panel.getByRole("button", { name: "Delete", exact: true })).toBeDisabled()
  await expect(panel.getByRole("button", { name: "Delete", exact: true })).toBeEnabled()
  await window.keyboard.press("F6")
  await window.keyboard.press("Tab")
  await expect(panel.getByRole("button", { name: "Cancel" })).toBeFocused()
  await window.keyboard.press("Tab")
  await window.keyboard.press("Enter")
  expect((await waiting).isError).toBeFalsy()
  await expect(panel.getByRole("heading")).toHaveText("Deleted")
  expect(left()).toEqual(["OTHER-1"])
})

test("#31 the end of the session takes the question away from a later approval", async ({ computer, products, start }) => {
  const { window, panel, removeOnSite, left, used } = await openSession({ computer, products, start }, CODEX, "fuseki")
  await removeOnSite()
  await expect(panel.getByRole("heading")).toContainText("Delete “")
  await window.getByRole("region", { name: "Codex terminal" }).getByRole("textbox").focus()
  await window.keyboard.type("exit\r")
  await expect(window.getByRole("heading", { name: "Session ended" })).toBeVisible()
  await expect(panel.getByRole("heading")).toHaveText("Cancelled")
  await expect(panel.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0)
  expect([left().length, used("delete_work_item")]).toEqual([2, 0])
})

for (const [what, change] of [
  ["record", ({ records }) => { for (const record of records.all) record.revision += 1 }],
  ["account", realm => { realm.account = "somebody else"; realm.expiresIn = 1 }],
  ["right to delete", realm => { realm.mayDelete = false }],
  ["access", realm => { realm.agent = "forbidden" }],
] as const satisfies readonly (readonly [string, (realm: Products["fuseki"]) => void])[]) {
  test(`#33 nothing is deleted when the ${what} changed after the question`, async ({ computer, products, start }) => {
    // Every use of a short access reads the account anew.
    products.fuseki.expiresIn = 1
    const { window, panel, realm, remove, left, used, decided } = await openSession({ computer, products, start }, CODEX, "fuseki")
    const waiting = remove()
    await expect(panel.getByRole("heading")).toContainText("Delete “")
    change(realm)
    await approve(panel)
    await expect(panel.getByRole("heading")).toHaveText("Review the record again before deleting.")
    await expect(panel).toContainText("Nothing was deleted.")
    expect(await decided(waiting)).toMatchObject({ outcome: "refused", answer: { state: "stale" } })
    expect([left().length, used("delete_work_item")]).toEqual([2, 0])
    if (what !== "record") return
    await window.screenshot({ path: "artifacts/screens/approval-stale.png" })
    // The same record needs a fresh question, which then shows the new revision.
    const again = remove()
    await expect(panel.getByRole("heading")).toContainText("Delete “")
    await approve(panel)
    expect(await decided(again)).toMatchObject({ answer: { state: "deleted" } })
    expect(used("delete_work_item")).toBe(1)
  })
}

test("#33 an agent that read an older canvas asks nobody, and another account on the site doesn't either", async ({ computer, products, start }) => {
  const { panel, realm, remove, removeOnSite, left } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  for (const record of realm.records.all) record.revision = 13
  expect(textOf(await remove())).toContain("The record changed since it was read. Mentat is at version 13 now.")
  realm.siteAccount = "somebody else"
  expect(textOf(await removeOnSite())).toContain("The member uses another account on the site of Mentat than this agent has.")
  await expect(panel).toHaveCount(0)
  expect(left()).toHaveLength(2)
})

test("#33 another account that signs in on the site after the question ends it", async ({ computer, products, start }) => {
  const { panel, realm, removeOnSite, left, used } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  await removeOnSite()
  await expect(panel.getByRole("heading")).toContainText("Delete “")
  realm.siteAccount = "somebody else"
  await approve(panel)
  await expect(panel.getByRole("heading")).toHaveText("Review the record again before deleting.")
  expect([left().length, used("delete_entry")]).toEqual([2, 0])
})

test("#32 a lost answer is looked up by its key, and the delete isn't sent again", async ({ computer, products, start }) => {
  const { window, panel, realm, remove, left, used, decided } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  realm.lost = "delete_entry"
  products.server.slow = { match: /mcp\.mentat/, milliseconds: 400 }
  const waiting = remove()
  await approve(panel)
  await expect(panel.getByRole("button", { name: "Delete", exact: true })).toBeDisabled()
  await expect(panel.getByRole("heading")).toHaveText("Checking outcome…")
  await window.screenshot({ path: "artifacts/screens/approval-checking.png" })
  expect(await decided(waiting)).toMatchObject({ outcome: "answered", answer: { state: "deleted" } })
  await expect(panel.getByRole("heading")).toHaveText("Deleted")
  expect([left(), used("delete_entry")]).toEqual([["OTHER-1"], 1])
})

test("#32 while the product stays away the outcome stays unknown, and the member can check again", async ({ computer, products, start }) => {
  const { window, panel, realm, remove, left, used, decided } = await openSession({ computer, products, start }, CODEX, "fuseki")
  realm.dropped = "delete_work_item"
  realm.brokenTool = "get_change_set"
  const waiting = remove()
  await approve(panel)
  await expect(panel.getByRole("heading")).toHaveText("Outcome unknown", { timeout: 15_000 })
  await window.screenshot({ path: "artifacts/screens/approval-unknown.png" })
  expect(await decided(waiting)).toMatchObject({ outcome: "refused", answer: { state: "unconfirmed" } })
  realm.brokenTool = undefined
  await panel.getByRole("button", { name: "Check again" }).click()
  await expect(panel.getByRole("heading")).toHaveText("Nothing was deleted")
  await expect(panel).toContainText("The request to delete KWB-7 never reached Fuseki.")
  expect([left().length, used("delete_work_item")]).toEqual([2, 1])
})

test("#32 the product's own refusal is shown in its words", async ({ computer, products, start }) => {
  const { window, panel, realm, remove, left } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  realm.records.refusal = { code: "CONFLICT", message: "CS-02 cannot be removed: a hypothesis about it has a started experiment." }
  const waiting = remove()
  await approve(panel)
  await expect(panel.getByRole("heading")).toHaveText("Nothing was deleted")
  await expect(panel).toContainText("CS-02 cannot be removed: a hypothesis about it has a started experiment.")
  expect(textOf(await waiting)).toContain("a started experiment")
  expect(left()).toHaveLength(2)
  await window.screenshot({ path: "artifacts/screens/approval-refused.png" })
})

test("#31 an account that may not delete, or an agent without access, reaches no question", async ({ computer, products, start }) => {
  const { panel, realm, ask, removeOnSite } = await openSession({ computer, products, start }, CODEX, "fuseki")
  realm.mayDelete = false
  expect((await computer.ask("codex")).tools?.map(({ name }) => name)).not.toContain("fuseki_delete_work_item")
  expect((await ask("fuseki_delete_work_item", { request: DELETES.fuseki.request })).isError).toBe(true)
  expect(textOf(await removeOnSite())).toContain("This agent's account may not delete in Fuseki. The member wasn't asked, and nothing was deleted.")
  realm.agent = "ended"
  expect((await removeOnSite()).isError).toBe(true)
  await expect(panel).toHaveCount(0)
  expect(realm.records.all).toHaveLength(2)
})

test("#31 everything an approval is bound to is in view at every size, however long the title is", async ({ computer, products, start }) => {
  const { app, window, panel, realm, remove } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  for (const record of realm.records.all) record.title = `KWB-5 test ${"a very long title that has to wrap ".repeat(14)}${"x".repeat(90)}`
  realm.projects = [{ id: PROJECT, name: "A project whose own name is far longer than the console is wide", records: [] }]
  const waiting = remove()
  await expect(panel).toBeVisible()
  /** The facts that aren't completely in view, and whether the last words are. */
  const hidden = () => panel.evaluate(element => {
    const question = element.querySelector(".question")
    if (!question) throw new Error("There is no question")
    const area = question.getBoundingClientRect()
    const texts = document.createTreeWalker(question, NodeFilter.SHOW_TEXT)
    const facts = ["Mentat", "CS-02", "Revision 12", "agent@example.test", "This can’t be undone.", "experiments left testing nothing."]
    const missing = new Set(facts)
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      for (const fact of facts) {
        const at = node.textContent?.indexOf(fact) ?? -1
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + fact.length)
        const inside = [...range.getClientRects()].every(({ top, bottom, left, right }) =>
          top >= area.top - 1 && bottom <= area.bottom + 1 && left >= area.left - 1 && right <= area.right + 1 && bottom <= innerHeight)
        if (inside) missing.delete(fact)
      }
    }
    return [...missing]
  })
  for (const [width, height] of [[1440, 900], [1586, 992], [1280, 720], [1920, 1080], [390, 844]] as const) {
    await resize(app, width, height)
    await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThanOrEqual(width)
    // The choices stay in view, however long the title is.
    for (const name of ["Cancel", "Delete"]) await expect(panel.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 })
    const fits = await panel.evaluate(element => {
      const console = element.closest(".console")?.getBoundingClientRect()
      const { left, right, bottom } = element.getBoundingClientRect()
      return console !== undefined && left >= console.left && right <= console.right && bottom <= console.bottom && element.scrollWidth <= element.clientWidth
        && [...element.querySelectorAll("button")].every(button => button.getBoundingClientRect().bottom <= bottom)
    })
    expect([width, fits]).toEqual([width, true])
    expect([width, await hidden()]).toEqual([width, []])
    await window.screenshot({ path: `artifacts/screens/approval-long-${width}.png` })
  }
  await panel.getByRole("button", { name: "Cancel" }).click()
  expect((await waiting).isError).toBe(true)
})

test("#31 in the smallest window Delete waits until the member read to the end", async ({ computer, products, start }) => {
  const { app, window, panel, realm, remove, left } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  for (const record of realm.records.all) record.title = "a very long title that has to wrap ".repeat(14)
  await window.getByRole("button", { name: "Console options" }).click()
  await window.getByRole("button", { name: "Larger terminal text" }).click()
  await resize(app, 390, 480)
  await expect.poll(() => window.evaluate(() => innerHeight)).toBeLessThanOrEqual(482)
  const waiting = remove()
  const confirm = panel.getByRole("button", { name: "Delete", exact: true })
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await expect(panel).toContainText("Scroll down to read all of it.")
  // Longer than any question needs to settle.
  await window.waitForTimeout(1500)
  await expect(confirm).toBeDisabled()
  await window.screenshot({ path: "artifacts/screens/approval-unread.png" })
  await panel.locator(".question").evaluate(element => { element.scrollTop = element.scrollHeight })
  await expect(panel).not.toContainText("Scroll down to read all of it.")
  await approve(panel)
  expect((await waiting).isError).toBeFalsy()
  expect(left()).toEqual(["OTHER-1"])
})

test("#31 a question that comes while another screen is open is announced there, with a way to it", async ({ computer, products, start }) => {
  const { app, window, panel, remove } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  const notice = window.getByRole("alert").filter({ hasText: "An agent asks to delete a record and waits for your answer." })
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(window.getByRole("heading", { name: "Agents and tools" })).toBeVisible()
  await expect(notice).toHaveCount(0)
  const waiting = remove()
  await expect(notice).toBeVisible()
  for (const [screen, heading] of [["Settings", "Agents and tools"], ["Routines", "Background routines"]] as const) {
    await window.getByRole("button", { name: screen, exact: true }).click()
    await expect(window.getByRole("heading", { name: heading })).toBeVisible()
    for (const [width, height] of [[1440, 900], [390, 844]] as const) {
      await resize(app, width, height)
      await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThanOrEqual(width)
      await expect(notice.getByRole("button", { name: "Go to Workspace" })).toBeInViewport({ ratio: 1 })
      expect(await window.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true)
      await window.screenshot({ path: `artifacts/screens/approval-waits-${screen.toLowerCase()}-${width}.png` })
    }
  }
  await notice.getByRole("button", { name: "Go to Workspace" }).click()
  await expect(panel.getByRole("heading")).toHaveText(`Delete “${TITLE}”?`)
  await expect(notice).toHaveCount(0)
  await panel.getByRole("button", { name: "Cancel" }).click()
  expect((await waiting).isError).toBe(true)
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(notice).toHaveCount(0)
})

test("#31 one click that sends several deletes tells the agent about each, and the member is asked about the first", async ({ computer, products, start }) => {
  const { app, window, panel, realm, ask, left, sentBySite } = await openSession({ computer, products, start }, CODEX, "fuseki")
  const item = (code: string) => `fetch('https://gateway.fuseki.dev/projectmanagement/work-items/${code}', { method: 'DELETE' }).catch(() => {})`
  realm.page = `<h1>Two items</h1><button onclick="${item("KWB-7")}; ${item("KWB-7")}; ${item("KWB-8")}">Delete both</button>`
  await siteOf(app, realm)?.evaluate(() => location.reload())
  await expect(siteOf(app, realm)?.getByRole("heading") ?? window.locator("#none")).toHaveText("Two items")
  const { text } = dataOf<{ text: string }>(await ask("read_page"))
  const answer = textOf(await ask("click", { handle: /\[(e\d+-\d+) button "Delete both"/.exec(text)?.[1] }))
  expect(answer.split("\n")).toEqual([
    `Workbench stopped the site's request to delete KWB-7 and asked the member about “${TITLE}” in its console. Nothing is deleted yet. Read the page again after the member decided.`,
    "Workbench stopped the site's request to delete KWB-8. Another delete is waiting in the Workbench console. The member has to finish it first. The member wasn't asked, and nothing was deleted.",
  ])
  await expect(panel.getByRole("heading")).toHaveText(`Delete “${TITLE}”?`)
  await panel.getByRole("button", { name: "Cancel" }).click()
  expect([left().length, sentBySite()]).toEqual([2, 0])
})

test("#32 a delete without an answer is looked up after Workbench closed and started again", async ({ computer, products, start }) => {
  const { app, window, panel, realm, remove, left, used } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  realm.lost = "delete_entry"
  realm.brokenTool = "get_history"
  void remove().catch(() => undefined)
  await approve(panel)
  await expect(panel.getByRole("heading")).toHaveText("Outcome unknown", { timeout: 15_000 })
  // Putting the message away doesn't make the outcome known.
  await panel.getByRole("button", { name: "Close" }).click()
  await leave(app)
  const note = await readFile(join(computer.data, "sent-deletes.json"), "utf8")
  expect(JSON.parse(note)).toMatchObject([{ product: "mentat", code: "CS-02", key: realm.records.keys[0]?.id }])
  expect(note).not.toContain("Solo developers")
  expect(realm.records.keys[0]?.outcome).toBeUndefined()

  realm.brokenTool = undefined
  const again = await start()
  await products.serveAgents(again.app)
  const outcome = again.window.locator(".approval")
  await expect(outcome.getByRole("heading")).toHaveText("Deleted", { timeout: 15_000 })
  await expect(outcome).toContainText("Mentat confirmed that “CS-02” is deleted.")
  await again.window.screenshot({ path: "artifacts/screens/approval-after-restart.png" })
  expect([left(), used("delete_entry")]).toEqual([["OTHER-1"], 1])
  expect(realm.records.keys).toMatchObject([{ outcome: "Completed" }])
  await outcome.getByRole("button", { name: "Close" }).click()
  await leave(again.app)
  expect(JSON.parse(await readFile(join(computer.data, "sent-deletes.json"), "utf8"))).toEqual([])
  expect(window.isClosed()).toBe(true)
})

test("#31 the member's own delete on the site needs no approval", async ({ computer, products, start }) => {
  const { app, realm, panel, sentBySite, ask } = await openSession({ computer, products, start }, CLAUDE, "mentat")
  expect((await ask("read_page")).isError).toBeFalsy()
  const site = siteOf(app, realm)
  if (!site) throw new Error("The product has no view")
  await site.evaluate(() => { (document.getElementById("sure") as HTMLElement).hidden = false })
  const at = await site.getByRole("button", { name: "Delete it" }).boundingBox()
  if (!at) throw new Error("The button isn't on the page")
  await app.evaluate(({ webContents }, { x, y }) => {
    const contents = webContents.getAllWebContents().find(candidate => candidate.getURL().startsWith("https://mentat.business"))
    for (const type of ["mouseDown", "mouseUp"] as const) contents?.sendInputEvent({ type, x, y, button: "left", clickCount: 1 })
  }, { x: Math.round(at.x + at.width / 2), y: Math.round(at.y + at.height / 2) })
  await expect.poll(sentBySite).toBe(1)
  await expect(panel).toHaveCount(0)
  expect((await views(app)).some(({ visible }) => visible)).toBe(true)
})
