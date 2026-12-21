import { AGENTS, textOf, type TestAgent } from "../e2e/agent-session.ts"
import { expect, openSettings, productRow, screen, test, views, type Workbench } from "../e2e/workbench.ts"
import type { Computer } from "../fixtures/computer.ts"
import { LIVE_PRODUCTS, signInWith } from "./accounts.ts"
import { answerOf, mentatEntry, mentatProject, refuseServiceWrites, signInTo, siteOf, type Ask, type Entry } from "./steps.ts"

test.use({ network: true })

/** Copies of the real programs. Without them a small client plays the agent. */
const REAL = { claude: process.env["WORKBENCH_REAL_CLAUDE"], codex: process.env["WORKBENCH_REAL_CODEX"] }
const [, FUSEKI] = LIVE_PRODUCTS
/** A token of the sites lasts 300 seconds. The whole test still fits into the limit of the project. */
const LONGER_THAN_A_TOKEN_MS = 330_000

interface Item { readonly body: { readonly referenceCode: string, readonly title: string }, readonly version: number }
interface Read { readonly workItem: { readonly deletedAtUtc: string | null } }

/** Signs in to all three sites and opens a session, which needs nothing more. */
async function open(computer: Computer, start: () => Promise<Workbench>, agent: TestAgent) {
  const real = REAL[agent.command]
  const note = (type: string, description: string) => test.info().annotations.push({ type, description })
  note("agent", real === undefined ? "scripted client" : "copy of the real program")
  await computer.install(agent.command, { version: agent.version, signedIn: true, ...(real !== undefined && { real }) })
  const { app, window } = await start()
  await refuseServiceWrites(app, LIVE_PRODUCTS, /^PUT gateway\.mentat\.business\/business-intelligence\/me\/selection$/)
  const ask: Ask = async (tool, input) => {
    const begun = Date.now()
    const reply = await computer.ask(agent.command, tool, input)
    note("milliseconds", `${tool} ${Date.now() - begun}`)
    return reply
  }
  await window.getByRole("radio", { name: agent.name }).click()
  await window.getByRole("button", { name: "Set up later" }).click()
  await signInTo(app, window, LIVE_PRODUCTS)
  await openSettings(window)
  await window.getByRole("button", { name: "Continue" }).click()
  await expect(screen(window, `${agent.name} terminal`)).toContainText("> ", { timeout: 30_000 })
  const read = async () => {
    await answerOf(ask("mentat_list_portfolios", { request: {} }))
    await answerOf(ask("fuseki_list_portfolios", {}))
    await answerOf(ask("benevox_list_channels", {}))
  }
  return { app, window, ask, note, read }
}

for (const agent of AGENTS) {
  test(`#22 ${agent.name} reads, changes and deletes as the account on each live site, also after its token ended`, async ({ computer, start }) => {
    const { app, window, ask, note, read } = await open(computer, start, agent)
    await test.step("reads in all three", read)

    await test.step("changes and deletes its own records in Mentat and Fuseki", async () => {
      const project = await mentatProject(ask, note)
      const title = `KWB-5 test ${new Date().toISOString()}`
      const entry = await mentatEntry(ask, project, title)
      note("created in Mentat", `entry ${title}`)
      const changed = await answerOf<Entry>(ask("mentat_update_entry", { request: { projectId: project.id, canvasVersion: entry.canvasVersion, entryId: entry.id, title: `${title} (2)` } }))
      expect([changed.id, changed.title]).toEqual([entry.id, `${title} (2)`])
      await answerOf(ask("mentat_delete_entry", { request: { projectId: project.id, canvasVersion: changed.canvasVersion, entryId: entry.id } }))
      expect((await ask("mentat_get_entry", { request: { projectId: project.id, entryId: entry.id } })).isError).toBe(true)

      const { sources } = await answerOf<{ sources: { product: string, projects?: { id: string }[] }[] }>(ask("list_sources", { search: "Harness" }))
      const projectKey = sources.find(({ product }) => product === "Fuseki")?.projects?.[0]?.id
      const created = await answerOf<Item>(ask("fuseki_create_work_item", { request: { projectKey, title, itemTypeName: "Epic" } }))
      const { referenceCode } = created.body
      note("created in Fuseki", `${referenceCode} ${title}`)
      let deleted = false
      try {
        const renamed = await answerOf<Item>(ask("fuseki_update_work_item", { request: { referenceCode, expectedVersion: created.version, title: `${title} (2)` } }))
        expect(renamed.body.title).toBe(`${title} (2)`)
        await answerOf(ask("fuseki_delete_work_item", { request: { referenceCode } }))
        deleted = true
        expect((await answerOf<Read>(ask("fuseki_get_work_item", { request: { referenceCode } }))).workItem.deletedAtUtc).not.toBeNull()
      } finally {
        // The item goes also when a check fails: the test organisation's plan holds 300 items in all.
        if (!deleted) await answerOf(ask("fuseki_delete_work_item", { request: { referenceCode } }))
      }
    })

    await test.step("goes on after the token ended, with every site out of sight", async () => {
      await openSettings(window)
      await expect.poll(async () => (await views(app)).some(({ visible }) => visible)).toBe(false)
      await window.waitForTimeout(LONGER_THAN_A_TOKEN_MS)
      await read()
      expect((await views(app)).some(({ visible }) => visible)).toBe(false)
      await window.getByRole("button", { name: "Workspace", exact: true }).click()
    })
  })

  test(`#14 #22 ${agent.name} says when nobody is signed in to a live site, and goes on after the next sign-in`, async ({ computer, start }) => {
    if (!FUSEKI) throw new Error("Fuseki is missing")
    const { app, window, ask, read } = await open(computer, start, agent)
    await read()
    const site = await siteOf(app, FUSEKI)
    await window.getByRole("button", { name: "Fuseki", exact: true }).click()
    // What the site's own button sends first. It ends this browser's sign-in, and no other session of the test login.
    const status = await site.evaluate(async () => {
      const { csrfToken } = await (await fetch("/api/auth/csrf")).json() as { csrfToken: string }
      return (await fetch("/api/auth/signout", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-auth-return-redirect": "1" }, body: new URLSearchParams({ csrfToken, callbackUrl: "/" }) })).status
    })
    expect(status).toBe(200)
    const refused = await ask("fuseki_list_portfolios", {})
    expect([refused.isError, textOf(refused)]).toEqual([true, "Nobody is signed in to Fuseki. The member can sign in on its tab."])
    await answerOf(ask("benevox_list_channels", {}))
    await site.evaluate(landing => { location.href = landing }, FUSEKI.landing)
    await expect(window.getByRole("button", { name: "Fuseki", exact: true })).toHaveClass("out", { timeout: 45_000 })
    await openSettings(window)
    await expect(productRow(window, "fuseki")).toContainText("Signed out")
    await window.getByRole("button", { name: "Sign in to Fuseki" }).click()
    // The identity provider may still know this browser, and then asks for nothing.
    const [tab, form] = [window.getByRole("button", { name: "Fuseki", exact: true }), site.locator("#username")]
    await expect.poll(async () => await form.isVisible() || await tab.getAttribute("class") !== "out", { timeout: 45_000 }).toBe(true)
    if (await form.isVisible()) await signInWith(FUSEKI, site)
    await expect(tab).not.toHaveClass("out", { timeout: 45_000 })
    await read()
    await expect(window.locator(".status [role=status]")).toHaveText(`${agent.name} ready`)
  })
}
