import type { Page } from "@playwright/test"

import { OTHER_MEMBER } from "../fixtures/product-realm.ts"
import { AGENTS, connectAgent, openSite, textOf } from "./agent-session.ts"
import { expect, siteOf, test } from "./workbench.ts"

const [CLAUDE] = AGENTS
const [ONE, TWO] = ["KWB-1", "KWB-2"]

interface Heard { readonly type: string, readonly kind: string, readonly detail: unknown }
/** What the fake site's own world holds: the mark of its document, the pages its router went to and the events it heard. */
interface PageState { readonly kept?: number, readonly routed?: number, readonly heard?: readonly Heard[] }
type Reply = "answers" | "refuses" | "silent"

const stateOf = (site: Page) => site.evaluate(() => {
  const { kept, routed, heard } = window as unknown as PageState
  return { kept, routed, heard }
})
const reply = (site: Page, kind: "navigate" | "refresh", to: Reply) =>
  site.evaluate(([one, two]) => { (window as unknown as { replies: Record<string, Reply> }).replies[one] = two }, [kind, to] as const)
/** Marks the document on screen. A new document doesn't have the mark. */
const keep = (site: Page) => site.evaluate(() => { (window as unknown as PageState & { kept: number }).kept = 1 })

test("#R a site of the navigation contract opens records and shows an agent's change without a new document, and every fallback still works", async ({ computer, products, start }) => {
  test.setTimeout(120_000)
  const { fuseki } = products
  fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
  fuseki.drawDelay = 50
  fuseki.ownNavigation = true
  fuseki.navigation = { navigate: "answers", refresh: "answers" }
  fuseki.redirects = { "/dashboard/backlog": "/dashboard/items/KWB-1" }
  for (const id of [ONE, TWO]) fuseki.records.set(id, { title: `Item ${id}` })
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, [])
  await openSite(products, app, window, "fuseki")
  const site = siteOf(app, fuseki)
  if (!site) throw new Error("Fuseki has no view")
  const ask = async (tool: string, input: object) => {
    const answer = await computer.ask(CLAUDE.command, tool, input)
    expect(answer.isError, textOf(answer)).toBeFalsy()
    return answer
  }
  const show = async (id: string) => {
    const answer = await ask("show", { webUrl: fuseki.addressOf(id) })
    await expect(site.locator(`[data-entity="${id}"]`)).toBeVisible()
    return answer
  }
  const rename = async (id: string, title: string) => {
    await ask("fuseki_update_work_item", { request: { referenceCode: id, title } })
    await expect(site.locator(`[data-entity="${id}"] h1`)).toHaveText(title)
  }
  const heard = async () => (await stateOf(site)).heard ?? []
  const newDocument = async () => {
    const { kept, heard: events } = await stateOf(site)
    return kept === undefined && events?.length === 0
  }
  await show(ONE)
  await keep(site)

  // The event leaves Workbench's own world as a string, the page's world parses it, and its answer comes back.
  let before = (await heard()).length
  const opened = await show(TWO)
  expect((await heard()).slice(before)).toEqual([
    { type: "kyiaku:navigate", kind: "string", detail: expect.stringMatching(new RegExp(`^\\{"id":"[\\w-]+","href":"${fuseki.addressOf(TWO).replaceAll("/", "\\/")}"\\}$`)) as unknown },
  ])
  expect(opened.answered - opened.asked).toBeLessThan(5000)
  expect(await stateOf(site)).toMatchObject({ kept: 1, routed: 0 })

  // A product tool changed the record on screen. The site fetches its data again, in the same document.
  before = (await heard()).length
  await rename(TWO, "Renamed by the agent")
  expect((await heard()).slice(before)).toEqual([{ type: "kyiaku:refresh", kind: "string", detail: expect.stringMatching(/^\{"id":"[\w-]+"\}$/) as unknown }])
  // A change of a record elsewhere: the site goes there, and then fetches its data again.
  before = (await heard()).length
  await rename(ONE, "Changed elsewhere")
  expect((await heard()).slice(before).map(({ type }) => type)).toEqual(["kyiaku:navigate", "kyiaku:refresh"])
  expect(await stateOf(site)).toMatchObject({ kept: 1, routed: 0 })

  // A page that sends the site on to another one: the site never answers for the address asked for, and nobody waits for that.
  await show(TWO)
  const redirected = await ask("navigate", { webUrl: `${fuseki.product.origin}/dashboard/backlog` })
  expect(redirected.answered - redirected.asked).toBeLessThan(5000)
  // Playwright hears of a new address a moment after the site did.
  await expect.poll(() => site.url()).toBe(fuseki.addressOf(ONE))
  expect(await stateOf(site)).toMatchObject({ kept: 1, routed: 0 })

  // The page on screen writes its own address anew, as the real sites do a moment after they loaded. The site is still on its way.
  await site.evaluate(() => document.addEventListener("kyiaku:navigate", () => history.replaceState({}, "", location.href), { once: true }))
  await show(TWO)
  expect(await stateOf(site)).toMatchObject({ kept: 1, routed: 0 })
  await show(ONE)

  // A refused event: the site's router, in the same document.
  await reply(site, "navigate", "refuses")
  await show(TWO)
  expect(await stateOf(site)).toMatchObject({ kept: 1, routed: 1 })
  // An event that nobody answers: the router after 10 seconds.
  await reply(site, "navigate", "silent")
  const waited = await show(ONE)
  expect(waited.answered - waited.asked).toBeGreaterThanOrEqual(10_000)
  expect(await stateOf(site)).toMatchObject({ kept: 1, routed: 2 })
  // No attribute: the router, and not one event.
  await site.evaluate(() => document.documentElement.removeAttribute("data-kyiaku-navigation"))
  before = (await heard()).length
  await show(TWO)
  expect(await stateOf(site)).toMatchObject({ kept: 1, routed: 3 })
  expect(await heard()).toHaveLength(before)
  // Refused and no router: a new document.
  await site.evaluate(() => {
    document.documentElement.setAttribute("data-kyiaku-navigation", "1")
    delete (window as { next?: unknown }).next
  })
  await reply(site, "navigate", "refuses")
  await show(ONE)
  expect(await newDocument()).toBe(true)

  // A refused refresh after a change: a new document with the new data.
  await keep(site)
  await reply(site, "refresh", "refuses")
  await rename(ONE, "Changed once more")
  expect(await newDocument()).toBe(true)
  // The page loads itself anew while it is asked for another one, as Fuseki's does after a refresh.
  await site.evaluate(() => document.addEventListener("kyiaku:navigate", () => location.reload(), { once: true }))
  await show(TWO)
  expect(await newDocument()).toBe(true)
  await show(ONE)

  // Another account signed in: a new document, and no event.
  await keep(site)
  fuseki.account = OTHER_MEMBER
  // The site's next request brings the new account's cookie, as a switch on the real sites does.
  await site.evaluate(() => fetch(`${location.pathname}?part=1`))
  await expect.poll(async () => textOf(await computer.ask(CLAUDE.command, "fuseki_list_work_items", { request: { projectKey: "KWB" } }))).toContain("other@example.test")
  await show(TWO)
  expect(await newDocument()).toBe(true)
})
