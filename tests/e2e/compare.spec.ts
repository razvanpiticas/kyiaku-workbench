import type { ElectronApplication } from "@playwright/test"

import { OTHER_MEMBER, type FakeAccount, type ProductRealm } from "../fixtures/product-realm.ts"
import { AGENTS, connectAgent, dataOf, openSite, textOf } from "./agent-session.ts"
import { expect, openSettings, productRow, siteOf, test, views } from "./workbench.ts"

const WORKBENCH = "11111111-1111-4111-8111-111111111111"
const CHANNEL = "44444444-4444-4444-8444-444444444444"
const SEGMENTS = ["Solo developers launching their first SaaS", "Agencies"]
const NOTES = ["First launch setup"]
const SECRET_RECORD = "Figures nobody else may see"
const SIGNED_OUT = "Nobody is signed in to Fuseki. The member can sign in on its tab."

interface Source {
  readonly product: string
  readonly project?: string
  readonly outcome: string
  readonly reason?: string
  readonly leftOut?: string
  readonly answer?: { readonly records: readonly string[] }
  readonly choices?: readonly { readonly id: string, readonly name: string }[]
  readonly projects?: readonly { readonly id: string, readonly name: string }[]
}
interface Sources { readonly sources: readonly Source[] }

for (const agent of AGENTS) {
  test(`#22 ${agent.name} compares Mentat with Fuseki, hears about a denied source and opens Benevox beside it`, async ({ computer, products, start }) => {
    products.mentat.projects = [
      { id: WORKBENCH, name: "Workbench", records: SEGMENTS },
      { id: "22222222-2222-4222-8222-222222222222", name: "Closed", records: [SECRET_RECORD], forbidden: true },
    ]
    products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: NOTES }]
    products.benevox.projects = [{ id: CHANNEL, name: "Builders", records: ["From first build to first customer"] }]
    products.benevox.page = "<h1>Videos</h1><p>From first build to first customer</p>"
    const { app, window } = await connectAgent({ computer, products, start }, agent, ["mentat", "fuseki", "benevox"])
    const ask = (tool: string, input?: object) => computer.ask(agent.command, tool, input)

    expect(dataOf<Sources>(await ask("list_sources")).sources).toEqual([
      { product: "Mentat", outcome: "ready", projects: products.mentat.projects.map(({ id, name }) => ({ id, name })) },
      { product: "Fuseki", outcome: "ready", projects: [{ id: "KWB", name: "Workbench" }] },
      { product: "Benevox", outcome: "ready", projects: [{ id: CHANNEL, name: "Builders" }] },
    ])
    const compared = await ask("compare", { sources: [
      { product: "Mentat", project: "Workbench", tool: "list_work_items" },
      { product: "Mentat", project: "Closed", tool: "list_work_items" },
      { product: "Fuseki", project: "KWB", tool: "list_work_items" },
      { product: "Fuseki", project: "Nowhere", tool: "list_work_items" },
      { product: "Mentat", project: "Workbench", tool: "list_portfolios" },
      // The tool ignores the project, so its record may belong to another one.
      { product: "Fuseki", project: "KWB", tool: "get_insight", request: { recordId: "1", projectKey: "KWB" } },
      // This one takes the project and still answers for the record alone.
      { product: "Mentat", project: "Workbench", tool: "get_history", request: { recordId: "1" } },
    ] })
    // The same project name in two products stays apart, and the refusal hides no other answer.
    expect(dataOf<Sources>(compared).sources).toEqual([
      { product: "Mentat", project: "Workbench", outcome: "answered", answer: { records: SEGMENTS } },
      { product: "Mentat", project: "Closed", outcome: "denied", reason: "Access denied" },
      { product: "Fuseki", project: "Workbench", outcome: "answered", answer: { records: NOTES } },
      // Fuseki doesn't tell a missing project from a hidden one, so Workbench doesn't either.
      { product: "Fuseki", project: "Nowhere", outcome: "missing", reason: "Fuseki shows this account no project called Nowhere." },
      { product: "Mentat", project: "Workbench", outcome: "failed", reason: "list_portfolios doesn't keep to one project, so its answer can't be put under one. Call it on its own instead." },
      { product: "Fuseki", project: "Workbench", outcome: "failed", reason: "get_insight doesn't keep to one project, so its answer can't be put under one. Call it on its own instead." },
      { product: "Mentat", project: "Workbench", outcome: "failed", reason: "get_history doesn't keep to one project, so its answer can't be put under one. Call it on its own instead." },
    ])
    expect(textOf(compared)).not.toContain(SECRET_RECORD)

    // The products' own tools answer as they do anywhere else.
    expect(dataOf(await ask("mentat_list_work_items", { request: { projectId: WORKBENCH } }))).toEqual({ records: SEGMENTS })
    expect(dataOf(await ask("fuseki_get_work_item", { request: { referenceCode: "KWB-5" } }))).toEqual({ records: NOTES })
    expect(dataOf(await ask("benevox_get_channel", { request: { channelId: CHANNEL } }))).toEqual({ records: ["From first build to first customer"] })

    await window.getByRole("button", { name: "Mentat", exact: true }).click()
    expect(dataOf(await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio/videos" })))
      .toMatchObject({ product: "Benevox", address: "https://benevox.dev/dashboard/studio/videos" })
    await expect(window.getByRole("button", { name: "Benevox", exact: true })).toHaveAttribute("aria-pressed", "true")
    await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.url).toBe("https://benevox.dev/dashboard/studio/videos")
    expect(dataOf(await ask("read_page"))).toMatchObject({ product: "Benevox", text: "# Videos\nFrom first build to first customer" })
    await window.screenshot({ path: `artifacts/screens/compare-${agent.command}.png` })
  })
}

test("#22 an organisation with thousands of projects gets a short list, and a search finds any of them", async ({ computer, products, start }) => {
  products.fuseki.projects = Array.from({ length: 2996 }, (_, index) => ({ id: `P${index}`, name: `Harness with a name of its own ${index}`, records: [], closed: index === 2000 }))
  const [claude] = AGENTS
  await connectAgent({ computer, products, start }, claude, ["fuseki"])
  const list = async (input: object) => {
    const reply = await computer.ask("claude", "list_sources", input)
    // Claude Code puts an answer over 25,000 tokens into a file.
    expect(textOf(reply).length).toBeLessThan(25_000)
    return dataOf<Sources>(reply).sources.find(({ product }) => product === "Fuseki")
  }
  expect((await list({}))?.leftOut).toBe("2945 more active projects. Name one with search. 1 closed project.")
  expect(await list({ search: "its 2995" })).toEqual({ product: "Fuseki", outcome: "ready", projects: [{ id: "P2995", name: "Harness with a name of its own 2995" }] })
  expect(await list({ search: "P2000" })).toEqual({ product: "Fuseki", outcome: "ready", projects: [], leftOut: "1 closed project matches." })
  expect((await computer.ask("claude", "list_sources", { search: "" })).isError).toBe(true)
})

test("#22 without a sign-in to one product the agent still has the others, and two projects with one name need a choice", async ({ computer, products, start }) => {
  products.mentat.projects = [{ id: "a1", name: "Launch", records: ["one"] }, { id: "b2", name: "launch", records: ["two"] }]
    .map((project, index) => ({ ...project, id: `${index + 1}`.repeat(8) + "-1111-4111-8111-111111111111" }))
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [SECRET_RECORD] }]
  const [claude] = AGENTS
  const { app, window } = await connectAgent({ computer, products, start }, claude, ["mentat"])
  const ask = (tool: string, input?: object) => computer.ask("claude", tool, input)
  const names = async () => (await computer.ask("claude")).tools?.map(({ name }) => name) ?? []

  expect(dataOf<Sources>(await ask("list_sources")).sources).toMatchObject([
    { product: "Mentat", outcome: "ready" }, { product: "Fuseki", outcome: "signedOut", reason: SIGNED_OUT }, { product: "Benevox", outcome: "signedOut" },
  ])
  expect((await names()).filter(name => name.startsWith("fuseki_"))).toEqual([])
  const { sources } = dataOf<Sources>(await ask("compare", { sources: [
    { product: "Fuseki", project: "Workbench", tool: "list_work_items" },
    { product: "Mentat", project: "Launch", tool: "list_work_items" },
    { product: "Mentat", project: products.mentat.projects[1]?.id, tool: "list_work_items" },
  ] }))
  expect(sources).toMatchObject([
    { product: "Fuseki", project: "Workbench", outcome: "signedOut", reason: SIGNED_OUT },
    { product: "Mentat", project: "Launch", outcome: "ambiguous", choices: [{ name: "Launch" }, { name: "launch" }] },
    { product: "Mentat", project: "launch", outcome: "answered", answer: { records: ["two"] } },
  ])
  const direct = await ask("fuseki_list_work_items", { request: { projectKey: "KWB" } })
  expect([direct.isError, textOf(direct)]).toEqual([true, SIGNED_OUT])

  // The running session gets the tools as soon as the member is signed in.
  await openSite(products, app, window, "fuseki")
  await expect.poll(async () => (await computer.calls("claude")).filter(call => call === "claude fuseki tools changed").length).toBeGreaterThan(0)
  expect(await names()).toContain("fuseki_create_work_item")
  expect(dataOf(await ask("fuseki_list_work_items", { request: { projectKey: "KWB" } }))).toEqual({ records: [SECRET_RECORD] })

  products.mentat.agent = "forbidden"
  expect(textOf(await ask("mentat_list_work_items", { request: { projectId: products.mentat.projects[0]?.id } }))).toBe("Access denied. Mentat doesn't let this account use its tools.")
  await expect(window.locator(".status")).toContainText("Claude Code ready")
})

test("#22 every tool of the product is offered, with its own name, words and marks", async ({ computer, products, start }) => {
  products.mentat.projects = [{ id: WORKBENCH, name: "Workbench", records: SEGMENTS }]
  const [, codex] = AGENTS
  await connectAgent({ computer, products, start }, codex, ["mentat"])
  const { tools = [] } = await computer.ask("codex")
  const names = tools.map(({ name }) => name)
  expect(names).toEqual(expect.arrayContaining(["read_page", "compare", "mentat_add_entry", "mentat_retire_entry", "mentat_create_routine", "mentat_delete_entry", "mentat_purge"]))
  expect(tools.find(({ name }) => name === "mentat_list_work_items")?.description).toBe("list_work_items does what it says.")
  // What the agent's own question to the member goes by.
  expect(tools.filter(({ annotations }) => annotations?.destructiveHint).map(({ name }) => name)).toEqual(["click", "act", "mentat_delete_entry"])
})

test("#22 a delete goes through at once, without a question of Workbench, and the console lists no record that is gone", async ({ computer, products, start }) => {
  const entry = "33333333-3333-4333-8333-333333333333"
  products.mentat.projects = [{ id: WORKBENCH, name: "Workbench", records: [] }]
  products.mentat.records.set(entry, { title: "Old", revision: 12 })
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
  products.fuseki.records.set("KWB-7", { title: "Old item" })
  const [claude] = AGENTS
  const { window } = await connectAgent({ computer, products, start }, claude, ["mentat", "fuseki"])
  expect(dataOf(await computer.ask(claude.command, "mentat_delete_entry", { request: { projectId: WORKBENCH, entryId: entry, canvasVersion: 12 } }))).toEqual({ canvasVersion: 13 })
  expect(dataOf(await computer.ask(claude.command, "fuseki_delete_work_item", { request: { referenceCode: "KWB-7" } }))).toMatchObject({ body: { referenceCode: "KWB-7" } })
  expect([products.mentat.records.all, products.fuseki.records.all]).toEqual([[], []])
  await expect(window.getByRole("list", { name: /^Messages of / })).toHaveCount(0)
})

/** The member chooses another account on the site, or signs out there. Like the real sites, its page then loads anew. */
async function become(app: ElectronApplication, realm: ProductRealm, account: FakeAccount | undefined): Promise<void> {
  realm.member = account ? "member" : "signedOut"
  if (account) realm.account = account
  await siteOf(app, realm)?.evaluate(address => { location.href = address }, account ? realm.product.home : realm.product.landing)
  // The page brings the cookie of the new sign-in along.
  await expect.poll(() => app.evaluate(async ({ session }, [partition, url]) =>
    (await session.fromPartition(partition).cookies.get({ url, name: "session" }))[0]?.value ?? "", [`persist:${realm.product.id}`, realm.product.session] as const)).toBe(realm.cookie)
}

test("#22 the running session follows the member to another account, through a sign-out and back, and tells its agent", async ({ computer, products, start }) => {
  const { fuseki } = products
  fuseki.projects = [{ id: "KWB", name: "Workbench", records: NOTES }]
  const [claude] = AGENTS
  const { app, window } = await connectAgent({ computer, products, start }, claude, ["fuseki"])
  const list = () => computer.ask("claude", "fuseki_list_work_items", { request: { projectKey: "KWB" } })
  const actedAs = () => fuseki.calls.flatMap(({ tool, account }) => tool === "list_work_items" ? [account] : [])
  const process = await computer.session("claude")
  const [first, second] = [fuseki.account, OTHER_MEMBER]
  expect(dataOf(await list())).toEqual({ records: NOTES })

  await become(app, fuseki, second)
  const changed = await list()
  expect(textOf(changed)).toContain("The member switched the Fuseki account in Workbench from member@example.test to other@example.test.")
  expect(actedAs()).toEqual([first.id, second.id])
  expect(dataOf(await list())).toEqual({ records: NOTES })

  await become(app, fuseki, undefined)
  await expect(window.getByRole("button", { name: "Fuseki", exact: true })).toHaveClass("out")
  const refused = await list()
  expect([refused.isError, textOf(refused)]).toEqual([true, SIGNED_OUT])
  await openSettings(window)
  await expect(productRow(window, "fuseki")).toContainText("Signed out")
  await window.getByRole("button", { name: "Back to Workspace" }).click()

  await become(app, fuseki, first)
  await expect(window.getByRole("button", { name: "Fuseki", exact: true })).not.toHaveClass("out")
  expect(textOf(await list())).toContain("from other@example.test to member@example.test")
  expect(actedAs()).toEqual([first.id, second.id, second.id, first.id])
  // The same agent all along, in the same terminal.
  expect(await computer.session("claude")).toBe(process)
  await expect(window.locator(".status")).toContainText("Claude Code ready")
})

test("#22 the tools go on while no site is on screen, however often its token ends", async ({ computer, products, start }) => {
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: NOTES }]
  products.fuseki.expiresIn = 3
  const [claude] = AGENTS
  const { app, window } = await connectAgent({ computer, products, start }, claude, ["fuseki"])
  await openSettings(window)
  await expect.poll(async () => (await views(app)).some(({ visible }) => visible)).toBe(false)
  const asked = () => products.fuseki.calls.filter(({ url }) => url === products.fuseki.product.session).length
  const before = asked()
  for (let turn = 0; turn < 3; turn += 1) {
    expect(dataOf(await computer.ask("claude", "fuseki_list_work_items", { request: { projectKey: "KWB" } }))).toEqual({ records: NOTES })
    await window.waitForTimeout(3500)
  }
  expect(asked()).toBeGreaterThanOrEqual(before + 2)
})
