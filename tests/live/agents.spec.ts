import { chromium } from "@playwright/test"

import { AGENTS, dataOf, textOf } from "../e2e/agent-session.ts"
import { expect, openSettings, screen, test, views } from "../e2e/workbench.ts"
import { accountOf, hideAccount, LIVE_PRODUCTS } from "./accounts.ts"
import { answerOf, mentatProject, picture, refuseServiceWrites, signInTo, siteOf } from "./steps.ts"

test.use({ network: true })

/** Copies of the real programs. Without them a small client plays the agent. */
const REAL = { claude: process.env["WORKBENCH_REAL_CLAUDE"], codex: process.env["WORKBENCH_REAL_CODEX"] }
const [MENTAT, FUSEKI, BENEVOX] = LIVE_PRODUCTS

interface Listing { readonly sources: readonly { readonly product: string, readonly outcome: string, readonly projects?: readonly { readonly id: string, readonly name: string }[] }[] }
interface Compared { readonly sources: readonly { readonly product: string, readonly project?: string, readonly outcome: string, readonly reason?: string, readonly answer?: unknown }[] }
interface Reading { readonly product: string, readonly address: string, readonly text: string, readonly scrollTop: number, readonly stopped?: string }

for (const agent of AGENTS) {
  test(`#22 #23 ${agent.name} compares the live products and uses the live Benevox page, read only`, async ({ computer, start }) => {
    if (!MENTAT || !FUSEKI || !BENEVOX) throw new Error("A product is missing")
    const real = REAL[agent.command]
    test.info().annotations.push({ type: "agent", description: real === undefined ? "scripted client" : "copy of the real program" })
    const browser = await chromium.launch({ channel: "msedge" })
    await computer.install(agent.command, { version: agent.version, signedIn: true, ...(real !== undefined && { real }) })
    const { app, window } = await start()
    const writes = await refuseServiceWrites(app, LIVE_PRODUCTS)
    const ask = (tool: string, input?: object) => computer.ask(agent.command, tool, input)

    await window.getByRole("radio", { name: agent.name }).click()
    await window.getByRole("button", { name: "Set up later" }).click()
    await signInTo(app, window, LIVE_PRODUCTS)
    await openSettings(window)
    await window.getByRole("button", { name: "Continue" }).click()
    await expect(screen(window, `${agent.name} terminal`)).toContainText("> ")

    const segments = await mentatProject(ask, (type, description) => test.info().annotations.push({ type, description }))
    const { sources: found } = dataOf<Listing>(await ask("list_sources"))
    expect(found.map(({ product, outcome }) => [product, outcome])).toEqual([["Mentat", "ready"], ["Fuseki", "ready"], ["Benevox", "ready"]])
    const [items, channel] = [found[1]?.projects?.[0], found[2]?.projects?.[0]]
    if (!items || !channel) throw new Error("The test accounts have no project to compare")
    // Every product names the tools that this account may use. The agent has exactly those, however many there are.
    const tools = (await computer.ask(agent.command)).tools?.map(({ name }) => name) ?? []
    for (const { id } of LIVE_PRODUCTS) {
      const { tools: own } = await answerOf<{ tools: string[] }>(ask(`${id}_server_info`))
      expect(tools.flatMap(name => name.startsWith(`${id}_`) ? [name.slice(id.length + 1)] : []).sort()).toEqual([...own].sort())
      test.info().annotations.push({ type: `${id} tools offered`, description: String(own.length) })
    }

    const { sources } = dataOf<Compared>(await ask("compare", { sources: [
      { product: "Mentat", project: segments.id, tool: "get_block", request: { blockCode: "CS" } },
      { product: "Fuseki", project: items.id, tool: "list_work_items", request: { pageSize: 3 } },
      { product: "Benevox", project: channel.name, tool: "get_channel" },
    ] }))
    expect(sources[0]).toMatchObject({ product: "Mentat", project: segments.name, outcome: "answered" })
    expect(sources[0]?.answer).toBeTruthy()
    expect(sources[1]).toMatchObject({ product: "Fuseki", project: items.name, outcome: "answered", answer: { items: expect.anything() } })
    expect(sources[2]).toMatchObject({ product: "Benevox", project: channel.name, outcome: "answered", answer: { channel: { id: channel.id } } })
    // Mentat reads any record's history, whichever project the request names. Fuseki has a tool that takes an id alone.
    const nowhere = "00000000-0000-4000-8000-000000000000"
    expect(dataOf<Compared>(await ask("compare", { sources: [
      { product: "Mentat", project: segments.id, tool: "get_history", request: { table: "BlockEntries", entityId: nowhere } },
      { product: "Fuseki", project: items.id, tool: "get_sprint", request: { sprintId: nowhere, projectKey: items.id } },
    ] })).sources).toEqual([segments, items].map(({ name }) => expect.objectContaining({ project: name, outcome: "failed", reason: expect.stringContaining("doesn't keep to one project") })))
    // The sites need nothing beside what is named for them. A page that asked for more would say so here.
    for (const webUrl of [
      "https://mentat.business/dashboard/business-intelligence", `https://mentat.business/dashboard/business-intelligence/projects/${segments.id}`, "https://mentat.business/dashboard/business-intelligence/inbox",
      "https://fuseki.dev/dashboard", "https://fuseki.dev/dashboard/items", `https://fuseki.dev/dashboard/projects/${items.id}/board`, `https://fuseki.dev/dashboard/projects/${items.id}/backlog`,
      "https://benevox.dev/dashboard", "https://benevox.dev/dashboard/studio/library",
    ]) {
      const opened = dataOf<Reading>(await ask("navigate", { webUrl }))
      await window.waitForTimeout(4000)
      expect.soft([webUrl, opened.stopped, dataOf<Reading>(await ask("current_view")).stopped]).toEqual([webUrl, undefined, undefined])
    }

    // Benevox is checked for load, sign-in and the page read only, never for how it looks: whatever the site draws on
    // top, a dialog included, stays unanswered. Its published record marks name the content of its own.
    await window.getByRole("button", { name: "Mentat", exact: true }).click()
    expect(dataOf<Reading>(await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio/videos?view=table&channel=all" }))).toMatchObject({ product: "Benevox" })
    await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toContain("https://benevox.dev/dashboard/studio/videos")
    // A failed check may not print the account, so only yes or no is compared.
    expect((await accountOf(app, BENEVOX)).some(name => name.toLowerCase() === BENEVOX.username.toLowerCase())).toBe(true)
    const read = async () => dataOf<Reading>(await ask("read_page"))
    const site = await siteOf(app, BENEVOX)
    const record = site.locator("[data-entity]").first()
    await expect(record).toBeAttached({ timeout: 30_000 })
    const id = await record.getAttribute("data-entity") ?? ""
    // The read answers what the page itself shows, whichever of its parts is on top. The read joins the cells of a
    // table row with " | ", which the page doesn't show.
    const own = async () => {
      const words = (await read()).text.split("\n").flatMap(line => line.replace(/^#+ /, "").split(/\[e\d+-\d+ [^\]]*\]|(?:^|\s)\|(?:\s|$)/))
        .map(part => part.replace(/\s+/g, " ").trim().toLowerCase()).filter(part => part !== "")
      const shown = (await site.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").toLowerCase()
      return words.length > 0 && words.every(part => shown.includes(part))
    }
    await expect.poll(own, { timeout: 30_000, intervals: [1000] }).toBe(true)
    const shot = await ask("screenshot")
    expect(shot.content?.slice(0, 2).map(({ type }) => type)).toEqual(["text", "image"])
    await hideAccount(site, BENEVOX, await accountOf(app, BENEVOX))
    await picture(browser, app, window, site, `22-${agent.command}-benevox-videos`)
    expect(dataOf<Reading>(await ask("navigate", { webUrl: `https://benevox.dev/dashboard/studio/videos/${id}` }))).toMatchObject({ product: "Benevox" })
    await expect.poll(() => new URL(site.url()).pathname, { timeout: 20_000 }).toBe(`/dashboard/studio/videos/${id}`)
    await expect(site.locator(`[data-entity="${id}"]`).first()).toBeAttached({ timeout: 30_000 })
    await expect.poll(own, { timeout: 30_000, intervals: [1000] }).toBe(true)
    expect((await read()).address).toBe(`https://benevox.dev/dashboard/studio/videos/${id}`)
    await hideAccount(site, BENEVOX, await accountOf(app, BENEVOX))
    await picture(browser, app, window, site, `23-${agent.command}-benevox-details`)
    for (const path of ["/api/auth/session", "//api/auth/session", "/%61pi/auth/session"]) {
      expect(textOf(await ask("navigate", { webUrl: `https://benevox.dev${path}` }))).toContain("Untrusted address")
    }
    // The member's own browser follows the doubled slash. A failed check may not print what is there, so only yes or no is compared.
    await site.evaluate(() => location.assign("https://benevox.dev//api/auth/session"))
    await expect.poll(() => new URL(site.url()).pathname, { timeout: 20_000 }).toBe("/api/auth/session")
    await site.waitForLoadState()
    expect(await site.evaluate(() => document.body.innerText.includes("accessToken"))).toBe(true)
    for (const tool of ["read_page", "current_view", "screenshot"]) {
      const answer = await ask(tool)
      expect([answer.isError, answer.content?.length, JSON.stringify(answer).includes("accessToken")]).toEqual([true, 1, false])
    }
    expect((await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio/videos" })).isError).toBeFalsy()
    await expect(window.locator(".status [role=status]")).toHaveText(`${agent.name} ready`)
    // Looking around may save where the member left off. Nothing else was sent, and not even that arrived.
    expect((await writes()).filter(write => !/^PUT gateway\.(benevox\.dev\/studio|mentat\.business\/business-intelligence)\/me\/selection$/.test(write))).toEqual([])
    await browser.close()
  })
}
