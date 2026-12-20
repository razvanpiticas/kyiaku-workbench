import type { ToolReply } from "../fixtures/computer.ts"
import { AGENTS, connectAgent, openSite } from "./agent-session.ts"
import { expect, siteOf, test } from "./workbench.ts"

const [CLAUDE] = AGENTS
const ROUNDS = 7
const [ONE, TWO] = ["KWB-1", "KWB-2"]
const PAGE = `<h1>Work</h1><button id="toggle" onclick="out.textContent = out.textContent === 'on' ? 'off' : 'on'">Toggle</button>
  <label>Title <input id="title"></label><p id="out">off</p><p>Launch the first video</p>`

/**
 * Workbench's own part of what an agent does on a page, with a site that answers at once and draws at once. A busy
 * computer stays far below these limits. The fixed waits of earlier versions alone took 300 milliseconds a step.
 */
const LIMIT_MS = {
  "read the page": 250,
  "click": 250,
  "type": 250,
  "press a key": 250,
  "mark": 250,
  "three steps in one call": 400,
  "outline a record that is on screen": 250,
  "open a record with the site's own navigation": 600,
} as const
type Measured = keyof typeof LIMIT_MS

test("#C Workbench's own part of using a page stays fast", async ({ computer, products, start }) => {
  const fuseki = products.fuseki
  fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
  fuseki.page = PAGE
  fuseki.drawDelay = 0
  fuseki.ownNavigation = true
  for (const id of [ONE, TWO]) fuseki.records.set(id, { title: `Item ${id}`, draws: `<main data-entity="${id}"><h1>Item ${id}</h1>${PAGE}</main>` })
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, [])
  await openSite(products, app, window, "fuseki")
  const site = siteOf(app, fuseki)
  if (!site) throw new Error("Fuseki has no view")
  const ask = async (tool: string, input?: object): Promise<ToolReply> => {
    const reply = await computer.ask(CLAUDE.command, tool, input)
    expect(reply.isError, JSON.stringify(reply.content)).toBeFalsy()
    return reply
  }
  // The first use of a page sets up what every later one uses.
  await ask("read_page")
  const taken = new Map<Measured, number[]>()
  const measure = async (name: Measured, use: () => Promise<ToolReply>) => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const { asked, answered } = await use()
      taken.set(name, [...taken.get(name) ?? [], answered - asked])
    }
  }

  await measure("read the page", () => ask("read_page"))
  await measure("click", () => ask("click", { name: "Toggle" }))
  await measure("type", () => ask("type", { name: "Title", text: "Launch" }))
  await measure("press a key", () => ask("press", { key: "Tab" }))
  await measure("mark", () => ask("mark", { text: "Launch the first video" }))
  await measure("three steps in one call", () => ask("act", { steps: [{ action: "click", name: "Toggle" }, { action: "type", name: "Title", text: "Next" }, { action: "unmark" }] }))
  await ask("show", { webUrl: fuseki.addressOf(ONE) })
  await measure("outline a record that is on screen", () => ask("show", { webUrl: fuseki.addressOf(ONE) }))
  const document = await site.evaluate(() => (window as unknown as { kept?: number }).kept = 1)
  let round = 0
  await measure("open a record with the site's own navigation", () => ask("show", { webUrl: fuseki.addressOf(round++ % 2 ? ONE : TWO) }))
  // The site went from record to record without loading a page.
  expect(await site.evaluate(() => (window as unknown as { kept?: number }).kept)).toBe(document)

  const report = [...taken].map(([name, times]) => {
    const sorted = [...times].sort((one, other) => one - other)
    return { name, median: sorted[Math.floor(sorted.length / 2)] ?? Number.NaN, worst: sorted.at(-1) ?? Number.NaN }
  })
  for (const { name, median, worst } of report) {
    test.info().annotations.push({ type: name, description: `median ${median} ms, worst ${worst} ms` })
    console.log(`${name}: median ${median} ms, worst ${worst} ms`)
  }
  expect(report.filter(({ name, median }) => median > LIMIT_MS[name])).toEqual([])
})
