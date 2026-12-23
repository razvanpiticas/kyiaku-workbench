import { chromium, type Page } from "@playwright/test"

import { AGENTS, dataOf, textOf } from "../e2e/agent-session.ts"
import { changes, expectLine, expectNoLine } from "../e2e/line.ts"
import { expect, openSettings, screen, test, views } from "../e2e/workbench.ts"
import { accountOf, hideAccount, LIVE_PRODUCTS, type LiveProduct } from "./accounts.ts"
import { answerOf, mentatEntry, mentatProject, picture, refuseCookies, refuseServiceWrites, signInTo, siteOf, type Entry } from "./steps.ts"

test.use({ network: true })

/** Copies of the real programs. Without them a small client plays the agent. */
const REAL = { claude: process.env["WORKBENCH_REAL_CLAUDE"], codex: process.env["WORKBENCH_REAL_CODEX"] }
const [MENTAT, FUSEKI, BENEVOX] = LIVE_PRODUCTS
const NOWHERE = "00000000-0000-4000-8000-000000000000"
/** Projects that Fuseki's own tests left behind in the organisation of the test login. */
const TEST_PROJECT = "Harness "
/** An item where the member sees it. Fuseki may open one in a dialog and keep the same item on the page beneath, hidden from readers. */
const seen = (code: string) => `[data-entity="${code}"]:not([aria-hidden=true] *)`

interface Project { readonly id: string, readonly name: string }
interface Listing { readonly sources: readonly { readonly projects?: readonly Project[], readonly leftOut?: string }[] }
interface Item { readonly body: { readonly referenceCode: string }, readonly version: number }

for (const agent of AGENTS) {
  test(`#25 #26 #27 #28 ${agent.name} changes its own test items in Fuseki, and records of all three live sites are outlined`, async ({ computer, start }) => {
    if (!MENTAT || !FUSEKI || !BENEVOX) throw new Error("A product is missing")
    const real = REAL[agent.command]
    const browser = await chromium.launch({ channel: "msedge" })
    await computer.install(agent.command, { version: agent.version, signedIn: true, ...(real !== undefined && { real }) })
    const { app, window } = await start()
    // Mentat draws an entry only after it remembered the entry's project as the one this login looked at last.
    const writes = await refuseServiceWrites(app, LIVE_PRODUCTS, /^PUT gateway\.mentat\.business\/business-intelligence\/me\/selection$/)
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
    await signInTo(app, window, LIVE_PRODUCTS)
    await openSettings(window)
    await window.getByRole("button", { name: "Continue" }).click()
    await expect(screen(window, `${agent.name} terminal`)).toContainText("> ", { timeout: 30_000 })
    // The question about cookies may lie over a record, which then gets no line.
    for (const product of LIVE_PRODUCTS) {
      await window.getByRole("button", { name: product.label, exact: true }).click()
      await refuseCookies(await siteOf(app, product))
    }
    const [mentat, fuseki, benevox] = [await siteOf(app, MENTAT), await siteOf(app, FUSEKI), await siteOf(app, BENEVOX)]

    await test.step("#25 two items with one title, and the one that was changed is outlined without a click", async () => {
      const { sources: [, items] } = dataOf<Listing>(await ask("list_sources", { search: TEST_PROJECT }))
      note("projects left out", items?.leftOut ?? "none")
      const project = items?.projects?.find(({ name }) => name.startsWith(TEST_PROJECT))
      if (!project) throw new Error("The test organisation has no test project")
      await window.getByRole("button", { name: "Benevox", exact: true }).click()
      // Each item goes again, also when a check fails: the test organisation's plan holds 300 items in all.
      const made: string[] = []
      try {
        const title = `KWB-5 test ${new Date().toISOString()}`
        const create = async (name: string) => {
          const created = await answerOf<Item>(ask("fuseki_create_work_item", { request: { projectKey: project.id, title: name } }))
          made.push(created.body.referenceCode)
          note("created in Fuseki", `${created.body.referenceCode} in ${project.name}`)
          return { ...created, webUrl: `https://fuseki.dev/dashboard/items/${created.body.referenceCode}` }
        }
        const [first, second] = [await create(title), await create(`${title} (2)`)]
        const { referenceCode } = first.body
        // Fuseki takes a second item with the same title for a repeated request, so it gets its title afterwards.
        await answerOf(ask("fuseki_update_work_item", { request: { referenceCode: second.body.referenceCode, expectedVersion: second.version, title } }))
        await expect.poll(visible, { timeout: 30_000 }).toBe(second.webUrl)
        await expectLine(app, window, fuseki, title, seen(second.body.referenceCode))

        await answerOf(ask("fuseki_update_work_item", { request: { referenceCode, expectedVersion: first.version, descriptionMarkdown: "Changed by a Workbench test." } }))
        await expect.poll(visible, { timeout: 30_000 }).toBe(first.webUrl)
        await expect(last).toHaveText(`${referenceCode}${title}Updated`)
        await expectLine(app, window, fuseki, title, seen(referenceCode))
        await expect(fuseki.locator(seen(referenceCode))).toContainText("Changed by a Workbench test.")
        await look(FUSEKI, fuseki, "25-fuseki-item")

        // #26 A list with both rows, and then the underlined result from a page without either.
        await fuseki.evaluate(address => location.assign(address), `/dashboard/projects/${project.id}/backlog`)
        await expect(fuseki.locator(`[data-entity="${second.body.referenceCode}"]`)).toBeVisible({ timeout: 30_000 })
        const own = fuseki.locator(`[data-entity="${referenceCode}"]`)
        // Fuseki scrolls back to the top once its page is complete.
        await expect(async () => {
          await own.evaluate(element => element.scrollIntoView({ block: "center" }))
          await fuseki.waitForTimeout(1500)
          await expect(own).toBeInViewport({ timeout: 100 })
        }).toPass()
        await expectLine(app, window, fuseki, title, `[data-entity="${referenceCode}"]`)
        await look(FUSEKI, fuseki, "26-fuseki-backlog")
        // An item opens over the list, which keeps its row behind the dialog.
        await fuseki.locator(`[data-entity="${referenceCode}"] a`).first().click()
        await expect(fuseki.getByRole("dialog")).toBeVisible()
        await expectLine(app, window, fuseki, title, `[role=dialog] [data-entity="${referenceCode}"]`)
        await look(FUSEKI, fuseki, "26-fuseki-dialog")
        await fuseki.evaluate(() => location.assign("/dashboard/inbox"))
        await expectNoLine(app, window)
        await window.getByRole("button", { name: title }).last().click()
        await expect.poll(visible, { timeout: 30_000 }).toBe(first.webUrl)
        await expectLine(app, window, fuseki, title, seen(referenceCode))

        expect(textOf(await show(`https://fuseki.dev/dashboard/items/${project.id}-999999`))).toBe("This item is missing.")
        await expectNoLine(app, window)
        await look(FUSEKI, fuseki, "28-fuseki-missing")
      } finally {
        for (const code of made) await answerOf(ask("fuseki_delete_work_item", { request: { referenceCode: code } }))
      }
    })

    await test.step("#26 #28 a Mentat entry opens at its own address, and one that isn't there marks nothing", async () => {
      const made: (Entry & { project: string, entity: string })[] = []
      const remove = async () => {
        for (const { project, canvasVersion, id } of made) await answerOf(ask("mentat_delete_entry", { request: { projectId: project, canvasVersion, entryId: id } }))
      }
      try {
        for (const name of ["KWB-5 test project", "KWB-5 test project 2"]) {
          const project = await mentatProject(ask, note, name)
          const entry = await mentatEntry(ask, project, `KWB-5 test ${new Date().toISOString()}`)
          note("created in Mentat", `entry ${entry.title} in ${name}`)
          made.push({ ...entry, project: project.id, entity: entry.id })
          // #25 The change itself opens its record and outlines it.
          await expect.poll(visible, { timeout: 30_000 }).toBe(entry.webUrl)
          await expectLine(app, window, mentat, entry.title, `[data-entity="${entry.id}"]`)
        }
        const [one, two] = made
        if (!one || !two) throw new Error("Mentat took no entry")
        const outlined = ({ title, entity }: typeof one) => expectLine(app, window, mentat, title, `[data-entity="${entity}"]`)

        expect(dataOf(await show(one.webUrl))).toMatchObject({ product: "Mentat" })
        await outlined(one)
        await look(MENTAT, mentat, "26-mentat-segment")
        expect(textOf(await show(`https://mentat.business/dashboard/business-intelligence/entries/${NOWHERE}?project=${one.project}`))).toBe("This entry is missing.")
        await expectNoLine(app, window)
        // The site's own address bar leaves the project out, and so does an address that somebody copied there.
        const copied = (entity: string) => `https://mentat.business/dashboard/business-intelligence/entries/${entity}`
        expect(textOf(await show(copied(NOWHERE)))).toBe("This entry is missing.")
        await expectNoLine(app, window)
        // The site looks in the project that was opened last, and Workbench finds the entry of the first one again.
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
      } finally {
        await remove()
      }
    })

    await test.step("#26 #27 #28 a Benevox video is outlined on its page and in the list, and a missing draft says so", async () => {
      await window.getByRole("button", { name: "Benevox", exact: true }).click()
      await benevox.evaluate(() => location.assign("/dashboard/studio/videos?view=table&channel=all"))
      const row = benevox.locator("tr[data-entity]").nth(2)
      await expect(row).toBeVisible({ timeout: 30_000 })
      const id = await row.getAttribute("data-entity")
      expect(dataOf(await show(`https://benevox.dev/dashboard/studio/videos/${id}`))).toMatchObject({ product: "Benevox" })
      // The page opens while the product is asked, so its title may come a moment after the outline. The row's button
      // names the record by its title alone, beside its code and state.
      await expect(last.locator("button")).not.toHaveAccessibleName(id ?? "")
      const title = await last.locator("button").getAttribute("aria-label") ?? ""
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
