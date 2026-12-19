import { readFile } from "node:fs/promises"

import { chromium, type Page } from "@playwright/test"
import { PRODUCTS } from "@workbench/products"

import { AGENTS, dataOf, textOf } from "../e2e/agent-session.ts"
import type { ToolReply } from "../fixtures/computer.ts"
import { changes, expectLine, expectNoLine } from "../e2e/line.ts"
import { expect, recordBrowser, screen, test, views } from "../e2e/workbench.ts"
import { accountOf, hideAccount, LIVE_PRODUCTS, signInWith, type LiveProduct } from "./accounts.ts"
import { connectAgentTo, picture, refuseServiceWrites, siteOf } from "./steps.ts"

test.use({ network: true })

/** Copies of the real programs. Without them a small client plays the agent. */
const REAL = { claude: process.env["WORKBENCH_REAL_CLAUDE"], codex: process.env["WORKBENCH_REAL_CODEX"] }
const [MENTAT, FUSEKI, BENEVOX] = LIVE_PRODUCTS
const NOWHERE = "00000000-0000-4000-8000-000000000000"
/** Projects that Fuseki's own tests left behind in the organisation of the test login. */
const TEST_PROJECT = /^Harness /

interface Project { readonly id: string, readonly name: string }
interface Listing { readonly sources: readonly { readonly projects?: readonly Project[] }[] }
interface Answer<T> { readonly outcome: string, readonly webUrl?: string, readonly answer: T }
interface Item { readonly body: { readonly referenceCode: string }, readonly version: number }
interface Block { readonly block: { readonly entries: readonly { readonly id: string }[] }, readonly customerSegments?: { readonly outline: readonly { readonly id: string }[] } }

/** The organisation has thousands of projects. Claude Code puts an answer that long into a file and names it. */
async function wholeOf<T>(reply: ToolReply): Promise<T> {
  const file = /saved to:? (.+?\.(?:txt|json))/.exec(textOf(reply))?.[1]
  if (file === undefined) return dataOf<T>(reply)
  const saved = JSON.parse(await readFile(file, "utf8")) as T | readonly { readonly text: string }[]
  return Array.isArray(saved) ? JSON.parse(saved[0]?.text ?? "") as T : saved as T
}

for (const agent of AGENTS) {
  test(`#25 #26 #27 #28 ${agent.name} changes its own test items in Fuseki, and records of all three live sites are outlined`, async ({ computer, start }) => {
    if (!MENTAT || !FUSEKI || !BENEVOX) throw new Error("A product is missing")
    const real = REAL[agent.command]
    const browser = await chromium.launch({ channel: "msedge" })
    await computer.install(agent.command, { version: agent.version, signedIn: true, ...(real !== undefined && { real }) })
    const { app, window } = await start()
    // Mentat draws an entry only after it remembered the entry's project as the one this login looked at last.
    const writes = await refuseServiceWrites(app, LIVE_PRODUCTS, "PUT gateway.mentat.business/business-intelligence/me/selection")
    const ask = (tool: string, input?: object) => computer.ask(agent.command, tool, input)
    const show = (webUrl: string) => ask("show", { webUrl })
    const visible = async () => (await views(app)).find(({ visible }) => visible)?.url
    const look = async (product: LiveProduct, site: Page, name: string) => {
      await hideAccount(site, product, await accountOf(app, product))
      await picture(browser, app, window, site, `focus-${agent.command}-${name}`)
    }
    const last = changes(window).last()
    const note = (type: string, description: string) => test.info().annotations.push({ type, description })
    note("agent", real === undefined ? "scripted client" : "copy of the real program")

    await window.getByRole("radio", { name: agent.name }).click()
    await window.getByRole("button", { name: "Set up later" }).click()
    for (const [index, product] of LIVE_PRODUCTS.entries()) {
      if (index > 0) await window.getByRole("button", { name: "Sign in to another product" }).click()
      await window.getByRole("button", { name: `Sign in to ${product.label}` }).click()
      const site = await siteOf(app, product)
      await site.locator("#username").waitFor()
      await signInWith(product, site)
      await expect(window.locator(".status .connected")).toHaveText(index === 0 ? "1 product connected" : `${index + 1} products connected`, { timeout: 45_000 })
    }
    const opened = await recordBrowser(app)
    await window.getByRole("button", { name: "Settings" }).click()
    for (const product of [MENTAT, FUSEKI]) await connectAgentTo(browser, window, product, opened)
    await window.getByRole("button", { name: "Continue" }).click()
    await expect(screen(window, `${agent.name} terminal`)).toContainText("> ", { timeout: 30_000 })
    const [mentat, fuseki, benevox] = [await siteOf(app, MENTAT), await siteOf(app, FUSEKI), await siteOf(app, BENEVOX)]
    const { sources: [segments, items] } = await wholeOf<Listing>(await ask("list_sources"))

    await test.step("#25 two items with one title, and the one that was changed is outlined without a click", async () => {
      const { answer } = await wholeOf<Answer<unknown>>(await ask("fuseki_list_projects"))
      const open = new Set([...JSON.stringify(answer).matchAll(/"key":"(\w+)"[^{}]*"archivedAtUtc":null/g)].map(([, key]) => key))
      const project = items?.projects?.find(({ id, name }) => TEST_PROJECT.test(name) && open.has(id))
      if (!project) throw new Error("The test organisation has no test project")
      await window.getByRole("button", { name: "Benevox", exact: true }).click()
      const title = `KWB-5 test ${new Date().toISOString()}`
      const create = async (name: string) => {
        const created = dataOf<Answer<Item>>(await ask("fuseki_create_work_item", { request: { projectKey: project.id, title: name } }))
        if (created.outcome !== "answered") throw new Error(`Fuseki refused a test item: ${JSON.stringify(created.answer)}`)
        note("created in Fuseki", `${created.answer.body.referenceCode} in ${project.name}`)
        return created
      }
      const [first, second] = [await create(title), await create(`${title} (2)`)]
      const { referenceCode } = first.answer.body
      expect([first.outcome, first.webUrl]).toEqual(["answered", `https://fuseki.dev/dashboard/items/${referenceCode}`])
      // Fuseki takes a second item with the same title for a repeated request, so it gets its title afterwards.
      const renamed = dataOf<Answer<Item>>(await ask("fuseki_update_work_item", { request: { referenceCode: second.answer.body.referenceCode, expectedVersion: second.answer.version, title } }))
      expect(renamed.outcome).toBe("answered")
      await expect.poll(visible, { timeout: 30_000 }).toBe(second.webUrl)
      await expectLine(app, window, fuseki, title, `[data-entity="${second.answer.body.referenceCode}"]`)

      const updated = dataOf<Answer<Item>>(await ask("fuseki_update_work_item", { request: { referenceCode, expectedVersion: first.answer.version, descriptionMarkdown: "Changed by a Workbench test." } }))
      expect(updated.outcome).toBe("answered")
      await expect.poll(visible, { timeout: 30_000 }).toBe(first.webUrl)
      await expect(last).toHaveText(`Updated Fuseki / ${project.name}DescriptionSaved in Fuseki.${title}`)
      await expectLine(app, window, fuseki, title, `[data-entity="${referenceCode}"]`)
      await expect(fuseki.locator(`[data-entity="${referenceCode}"]`)).toContainText("Changed by a Workbench test.")
      await look(FUSEKI, fuseki, "25-fuseki-item")

      // #26 A list with both rows, and then the underlined result from a page without either.
      await fuseki.evaluate(address => location.assign(address), `/dashboard/projects/${project.id}/backlog`)
      await expect(fuseki.locator(`[data-entity="${second.answer.body.referenceCode}"]`)).toBeVisible({ timeout: 30_000 })
      const own = fuseki.locator(`[data-entity="${referenceCode}"]`)
      // Fuseki scrolls back to the top once its page is complete.
      await expect(async () => {
        await own.evaluate(element => element.scrollIntoView({ block: "center" }))
        await fuseki.waitForTimeout(1500)
        await expect(own).toBeInViewport({ timeout: 100 })
      }).toPass({ timeout: 30_000 })
      await expectLine(app, window, fuseki, title, `[data-entity="${referenceCode}"]`)
      await look(FUSEKI, fuseki, "26-fuseki-backlog")
      // An item opens over the list, which keeps its row behind the dialog.
      await fuseki.locator(`[data-entity="${referenceCode}"] a`).first().click()
      await expect(fuseki.getByRole("dialog")).toBeVisible({ timeout: 20_000 })
      await expectLine(app, window, fuseki, title, `[role=dialog] [data-entity="${referenceCode}"]`)
      await look(FUSEKI, fuseki, "26-fuseki-dialog")
      await fuseki.evaluate(() => location.assign("/dashboard/inbox"))
      await expectNoLine(app, window)
      await window.getByRole("button", { name: title }).last().click()
      await expect.poll(visible, { timeout: 30_000 }).toBe(first.webUrl)
      await expectLine(app, window, fuseki, title, `[data-entity="${referenceCode}"]`)

      expect(textOf(await show(`https://fuseki.dev/dashboard/items/${project.id}-999999`))).toBe("This item is missing.")
      await expectNoLine(app, window)
      await look(FUSEKI, fuseki, "28-fuseki-missing")
    })

    await test.step("#26 #28 a Mentat entry opens at its own address, and one that isn't there marks nothing", async () => {
      const found: { project: string, entity: string, webUrl: string, title: string }[] = []
      for (const { id } of segments?.projects ?? []) {
        const { answer } = dataOf<Answer<Block>>(await ask("mentat_get_block", { request: { projectId: id, blockCode: "CS" } }))
        const entry = answer.customerSegments?.outline[0]
        if (!entry) continue
        const whole = dataOf<Answer<{ webUrl: string, title: string }>>(await ask("mentat_get_entry", { request: { projectId: id, entryId: entry.id } })).answer
        // The tools that change an entry answer with the same record. This login is offered none of them.
        const saved = PRODUCTS.find(product => product.id === "mentat")?.focus.saved
        expect(saved?.({ tool: "update_entry", request: { title: whole.title }, answer: whole })).toEqual({ webUrl: whole.webUrl, title: whole.title, verb: "Updated", fields: ["title"] })
        found.push({ project: id, entity: entry.id, webUrl: whole.webUrl, title: whole.title })
        if (found.length === 2) break
      }
      const [one, two] = found
      if (!one || !two) throw new Error("The test organisation has no two projects with a segment")
      const offered = (await computer.ask(agent.command)).tools?.filter(tool => /^mentat_(add|update)_entry$/.test(tool.name)) ?? []
      note("Mentat changes offered", String(offered.length))
      const outlined = ({ title, entity }: typeof one) => expectLine(app, window, mentat, title, `[data-entity="${entity}"]`)

      expect(dataOf(await show(one.webUrl))).toMatchObject({ product: "Mentat" })
      await expect(last).toHaveText(`Opened Mentat${one.title}`)
      await outlined(one)
      await look(MENTAT, mentat, "26-mentat-segment")
      expect(textOf(await show(`https://mentat.business/dashboard/business-intelligence/entries/${NOWHERE}?project=${one.project}`))).toBe("This entry is missing.")
      await expectNoLine(app, window)
      // The site's own address bar leaves the project out, and so does an address that somebody copied there.
      const copied = (entity: string) => `https://mentat.business/dashboard/business-intelligence/entries/${entity}`
      expect(textOf(await show(copied(NOWHERE)))).toBe("This entry is missing.")
      await expectNoLine(app, window)
      // The site looks in the project that was opened last, and Workbench finds the entry of the first one again.
      expect(textOf(await show(copied(two.entity)))).toBe("This entry is missing.")
      for (const address of [copied(one.entity), one.webUrl]) {
        expect(dataOf(await show(two.webUrl))).toMatchObject({ product: "Mentat" })
        await outlined(two)
        expect(dataOf(await show(address))).toMatchObject({ product: "Mentat" })
        await outlined(one)
      }
      await show(two.webUrl)
      await window.getByRole("button", { name: one.title }).last().click()
      await outlined(one)
      await look(MENTAT, mentat, "26-mentat-other-project")
    })

    await test.step("#26 #27 #28 a Benevox video is outlined on its page and in the list, and a missing draft says so", async () => {
      await window.getByRole("button", { name: "Benevox", exact: true }).click()
      await benevox.evaluate(() => location.assign("/dashboard/studio/videos?view=table&channel=all"))
      const row = benevox.locator("tr[data-entity]").nth(2)
      await expect(row).toBeVisible({ timeout: 30_000 })
      const id = await row.getAttribute("data-entity")
      expect(dataOf(await show(`https://benevox.dev/dashboard/studio/videos/${id}`))).toMatchObject({ product: "Benevox" })
      const title = await last.locator("button").textContent() ?? ""
      expect(title).not.toBe(id)
      await expectLine(app, window, benevox, title, `[data-entity="${id}"]`)
      await look(BENEVOX, benevox, "26-benevox-video")
      await benevox.evaluate(() => location.assign("/dashboard/studio/videos?view=table&channel=all"))
      await expectLine(app, window, benevox, title, `tr[data-entity="${id}"]`)
      await look(BENEVOX, benevox, "27-benevox-table")
      await benevox.getByLabel("Search").fill("no video has this title")
      await expectNoLine(app, window)
      await window.getByRole("button", { name: title }).last().click()
      await expectLine(app, window, benevox, title, `[data-entity="${id}"]`)

      expect(textOf(await show(`https://benevox.dev/dashboard/studio/videos/${NOWHERE}`))).toBe("This draft is missing.")
      await expectNoLine(app, window)
      await look(BENEVOX, benevox, "28-benevox-missing")
    })

    expect(textOf(await show("https://fuseki.dev.example.test/dashboard/items/KWB-5"))).toContain("Untrusted address")
    // Showing a record may save where the member left off. The sites sent nothing else.
    expect((await writes()).filter(write => !/^PUT gateway\.(benevox\.dev\/studio|mentat\.business\/business-intelligence)\/me\/selection$/.test(write))).toEqual([])
    await browser.close()
  })
}
