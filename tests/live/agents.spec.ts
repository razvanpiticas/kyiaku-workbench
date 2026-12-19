import { chromium, type ElectronApplication } from "@playwright/test"
import { PRODUCTS } from "@workbench/products"

import { AGENTS, dataOf, textOf } from "../e2e/agent-session.ts"
import { expect, recordBrowser, screen, test, views } from "../e2e/workbench.ts"
import { accountOf, hideAccount, LIVE_PRODUCTS, signInWith, type LiveProduct } from "./accounts.ts"
import { connectAgentTo, picture, siteOf } from "./steps.ts"

test.use({ network: true })

/** Copies of the real programs. Without them a small client plays the agent. */
const REAL = { claude: process.env["WORKBENCH_REAL_CLAUDE"], codex: process.env["WORKBENCH_REAL_CODEX"] }
const [MENTAT, FUSEKI, BENEVOX] = LIVE_PRODUCTS

interface Listing { readonly sources: readonly { readonly product: string, readonly outcome: string, readonly projects?: readonly { readonly id: string, readonly name: string }[] }[] }
interface Compared { readonly sources: readonly { readonly product: string, readonly project?: string, readonly outcome: string, readonly reason?: string, readonly answer?: unknown }[] }
interface Reading { readonly product: string, readonly address: string, readonly text: string, readonly scrollTop: number, readonly stopped?: string }

/** Stops and notes every request to the products' services that isn't a read. Workbench's own guard uses the step before. */
async function refuseWrites(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ session }, partitions) => {
    const writes: string[] = []
    Object.assign(globalThis, { writes })
    for (const partition of partitions) {
      session.fromPartition(partition).webRequest.onBeforeSendHeaders(({ method, url }, decide) => {
        const { host, pathname } = new URL(url)
        const write = host.startsWith("gateway.") && !["GET", "HEAD", "OPTIONS"].includes(method)
        if (write) writes.push(`${method} ${host}${pathname}`)
        decide({ cancel: write })
      })
    }
  }, LIVE_PRODUCTS.map(({ id }) => `persist:${id}`))
  return () => app.evaluate(() => (globalThis as unknown as { writes: string[] }).writes)
}

// Codex has its own access to both products here. Claude Code has none to Fuseki, which is the denied source.
for (const agent of [...AGENTS].reverse()) {
  test(`#22 #23 ${agent.name} compares the live products and uses the live Benevox page, read only`, async ({ computer, start }) => {
    if (!MENTAT || !FUSEKI || !BENEVOX) throw new Error("A product is missing")
    const real = REAL[agent.command]
    test.info().annotations.push({ type: "agent", description: real === undefined ? "scripted client" : "copy of the real program" })
    const connected: LiveProduct[] = agent.command === "codex" ? [MENTAT, FUSEKI] : [MENTAT]
    const browser = await chromium.launch({ channel: "msedge" })
    await computer.install(agent.command, { version: agent.version, signedIn: true, ...(real !== undefined && { real }) })
    const { app, window } = await start()
    const writes = await refuseWrites(app)
    const ask = (tool: string, input?: object) => computer.ask(agent.command, tool, input)

    await window.getByRole("radio", { name: agent.name }).click()
    await window.getByRole("button", { name: "Set up later" }).click()
    for (const [index, product] of [...connected, BENEVOX].entries()) {
      if (index > 0) await window.getByRole("button", { name: "Sign in to another product" }).click()
      await window.getByRole("button", { name: `Sign in to ${product.label}` }).click()
      const site = await siteOf(app, product)
      await site.locator("#username").waitFor()
      await signInWith(product, site)
      await expect(window.locator(".status .connected")).toHaveText(index === 0 ? "1 product connected" : `${index + 1} products connected`, { timeout: 45_000 })
    }
    const opened = await recordBrowser(app)
    await window.getByRole("button", { name: "Settings" }).click()
    for (const product of connected) await connectAgentTo(browser, window, product, opened)
    await window.getByRole("button", { name: "Continue" }).click()
    await expect(screen(window, `${agent.name} terminal`)).toContainText("> ")

    const { sources: found } = dataOf<Listing>(await ask("list_sources"))
    expect(found.map(({ product, outcome }) => [product, outcome])).toEqual([["Mentat", "ready"], ["Fuseki", connected.includes(FUSEKI) ? "ready" : "denied"]])
    const [segments] = found[0]?.projects ?? []
    const [items] = found[1]?.projects ?? [{ id: "KWB", name: "Workbench" }]
    if (!segments || !items) throw new Error("The test accounts have no project to compare")
    const tools = (await computer.ask(agent.command)).tools?.map(({ name }) => name) ?? []
    // The live products have every reading tool on the list and mark it as one. Nothing else comes through, beside the
    // ordinary changes for an account that may make them.
    const listed = PRODUCTS.filter(({ id }) => connected.some(product => product.id === id))
    const names = (of: "reads" | "changes") => listed.flatMap(({ id, agentActions }) =>
      (of === "reads" ? agentActions.reads : agentActions.changes.map(({ tool }) => tool)).map(name => `${id}_${name}`))
    const offered = tools.filter(name => /^(mentat|fuseki|benevox)_/.test(name) && !names("changes").includes(name))
    expect(offered.sort()).toEqual(names("reads").sort())
    test.info().annotations.push({ type: "tools offered", description: String(tools.length) })

    const { sources } = dataOf<Compared>(await ask("compare", { sources: [
      { product: "Mentat", project: segments.id, tool: "mentat_get_block", request: { blockCode: "CS" } },
      { product: "Fuseki", project: items.id, tool: "fuseki_list_work_items", request: { pageSize: 3 } },
    ] }))
    expect(sources[0]).toMatchObject({ product: "Mentat", project: segments.name, outcome: "answered" })
    expect(sources[0]?.answer).toBeTruthy()
    expect(sources[1]).toMatchObject(connected.includes(FUSEKI)
      ? { product: "Fuseki", project: items.name, outcome: "answered", answer: { items: expect.anything() } }
      : { product: "Fuseki", project: items.id, outcome: "denied", reason: "Access denied" })
    // Mentat reads any record's history, whichever project the request names.
    const history = { table: "BlockEntries", entityId: "00000000-0000-4000-8000-000000000000" }
    expect(tools).toContain("mentat_get_history")
    const { sources: [past] } = dataOf<Compared>(await ask("compare", { sources: [{ product: "Mentat", project: segments.id, tool: "mentat_get_history", request: history }] }))
    expect(past).toMatchObject({ project: segments.name, outcome: "failed", reason: expect.stringContaining("doesn't keep to one project") })
    const alone = dataOf<Compared["sources"][number]>(await ask("mentat_get_history", { request: { projectId: segments.id, ...history } }))
    expect(alone).toMatchObject({ product: "Mentat", outcome: "answered" })
    expect(alone).not.toHaveProperty("project")
    if (connected.includes(FUSEKI)) {
      // A real tool that takes an id alone. Its answer could belong to any project, so it isn't even asked.
      const { sources: [sprint] } = dataOf<Compared>(await ask("compare", { sources: [
        { product: "Fuseki", project: items.id, tool: "fuseki_get_sprint", request: { sprintId: "00000000-0000-4000-8000-000000000000", projectKey: items.id } },
      ] }))
      expect(sprint).toMatchObject({ project: items.name, outcome: "failed", reason: expect.stringContaining("doesn't keep to one project") })
    }
    // Nothing reaches the product for a tool that deletes.
    expect((await ask("mentat_delete_entry", { request: { projectId: segments.id, entryId: segments.id } })).isError).toBe(true)

    // The sites need nothing beside what is named for them. A page that asked for more would say so here.
    for (const webUrl of [
      "https://mentat.business/dashboard/business-intelligence", `https://mentat.business/dashboard/business-intelligence/projects/${segments.id}`, "https://mentat.business/dashboard/business-intelligence/inbox",
      ...connected.includes(FUSEKI) ? ["https://fuseki.dev/dashboard", "https://fuseki.dev/dashboard/items", `https://fuseki.dev/dashboard/projects/${items.id}/board`, `https://fuseki.dev/dashboard/projects/${items.id}/backlog`] : [],
      "https://benevox.dev/dashboard", "https://benevox.dev/dashboard/studio/library",
    ]) {
      const opened = dataOf<Reading>(await ask("navigate", { webUrl }))
      await window.waitForTimeout(4000)
      expect.soft([webUrl, opened.stopped, dataOf<Reading>(await ask("current_view")).stopped]).toEqual([webUrl, undefined, undefined])
    }

    // The related content opens in its own tab, beside the terminal that keeps running.
    await window.getByRole("button", { name: "Mentat", exact: true }).click()
    expect(dataOf<Reading>(await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio/videos?view=table" }))).toMatchObject({ product: "Benevox" })
    await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toContain("https://benevox.dev/dashboard/studio/videos")
    const read = async () => dataOf<Reading>(await ask("read_page"))
    await expect.poll(async () => (await read()).text, { timeout: 30_000, intervals: [1000] }).toMatch(/\[e\d+-\d+ field "Search"/)
    const handleOf = async (pattern: string) => new RegExp(`\\[(e\\d+-\\d+) ${pattern}`).exec((await read()).text)?.[1]
    const site = await siteOf(app, BENEVOX)
    const rows = site.locator("tbody tr")
    await expect(rows.first()).toBeVisible({ timeout: 20_000 })
    const all = await rows.count()
    const title = (await rows.first().getByRole("link").first().textContent()) ?? ""
    expect((await read()).text.includes(title)).toBe(true)
    await ask("type", { handle: await handleOf("field \"Search\""), text: title })
    await expect.poll(() => rows.count()).toBeLessThan(all)
    await expect.poll(() => new URL(site.url()).searchParams.get("q")).toBe(title)
    const shot = await ask("screenshot")
    expect(shot.content?.slice(0, 2).map(({ type }) => type)).toEqual(["text", "image"])
    await hideAccount(site, BENEVOX, await accountOf(app, BENEVOX))
    await picture(browser, app, window, site, `22-${agent.command}-benevox-search`)
    await ask("type", { handle: await handleOf("field \"Search\""), text: "" })
    await expect.poll(() => rows.count()).toBe(all)
    expect(dataOf<Reading>(await ask("scroll", { deltaY: 600 })).scrollTop).toBeGreaterThanOrEqual(0)
    await ask("scroll", { deltaY: -600 })
    const escaped = JSON.stringify(title).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const details = dataOf<Reading>(await ask("click", { handle: await handleOf(`link ${escaped}`) }))
    expect(details.product).toBe("Benevox")
    await expect.poll(() => new URL(site.url()).pathname, { timeout: 20_000 }).toMatch(/\/videos\/[0-9a-f-]{36}$/)
    await expect(site.locator("main h1")).toBeVisible({ timeout: 20_000 })
    expect((await read()).address).toBe(`${new URL(site.url()).origin}${new URL(site.url()).pathname}${new URL(site.url()).search}`)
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
