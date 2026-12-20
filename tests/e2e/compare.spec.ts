import { AGENTS, connectAgent, dataOf, openSite, textOf } from "./agent-session.ts"
import { expect, hasKeyring, leave, row, screen, test, views } from "./workbench.ts"

test.skip(!hasKeyring, "An agent gets no access without a keyring")

const WORKBENCH = "11111111-1111-4111-8111-111111111111"
const SEGMENTS = ["Solo developers launching their first SaaS", "Agencies"]
const NOTES = ["First launch setup"]
const SECRET_RECORD = "Figures nobody else may see"
const NOT_CONNECTED = "The member hasn't connected Claude Code to Fuseki, or that access ended. Only the member can connect it, in Workbench under Settings, Products for Claude Code."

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
    products.benevox.page = "<h1>Videos</h1><p>From first build to first customer</p>"
    const { app, window } = await connectAgent({ computer, products, start }, agent, ["mentat", "fuseki"])
    await openSite(products, app, window, "benevox")
    const ask = (tool: string, input?: object) => computer.ask(agent.command, tool, input)

    expect(dataOf<Sources>(await ask("list_sources")).sources).toEqual([
      { product: "Mentat", outcome: "ready", projects: products.mentat.projects.map(({ id, name }) => ({ id, name })) },
      { product: "Fuseki", outcome: "ready", projects: [{ id: "KWB", name: "Workbench" }] },
    ])
    const compared = await ask("compare", { sources: [
      { product: "Mentat", project: "Workbench", tool: "mentat_list_work_items" },
      { product: "Mentat", project: "Closed", tool: "mentat_list_work_items" },
      { product: "Fuseki", project: "KWB", tool: "fuseki_list_work_items" },
      { product: "Fuseki", project: "Nowhere", tool: "fuseki_list_work_items" },
      { product: "Mentat", project: "Workbench", tool: "mentat_list_portfolios" },
      // The tool ignores the project, so its record may belong to another one.
      { product: "Fuseki", project: "KWB", tool: "fuseki_get_insight", request: { recordId: "1", projectKey: "KWB" } },
      // This one takes the project and still answers for the record alone.
      { product: "Mentat", project: "Workbench", tool: "mentat_get_history", request: { recordId: "1" } },
    ] })
    // The same project name in two products stays apart, and the refusal hides no other answer.
    expect(dataOf<Sources>(compared).sources).toEqual([
      { product: "Mentat", project: "Workbench", outcome: "answered", answer: { records: SEGMENTS } },
      { product: "Mentat", project: "Closed", outcome: "denied", reason: "Access denied" },
      { product: "Fuseki", project: "Workbench", outcome: "answered", answer: { records: NOTES } },
      // Fuseki doesn't tell a missing project from a hidden one, so Workbench doesn't either.
      { product: "Fuseki", project: "Nowhere", outcome: "missing", reason: "Fuseki shows this account no project called Nowhere." },
      { product: "Mentat", project: "Workbench", outcome: "failed", reason: "mentat_list_portfolios doesn't keep to one project, so its answer can't be put under one. Call it on its own instead." },
      { product: "Fuseki", project: "Workbench", outcome: "failed", reason: "fuseki_get_insight doesn't keep to one project, so its answer can't be put under one. Call it on its own instead." },
      { product: "Mentat", project: "Workbench", outcome: "failed", reason: "mentat_get_history doesn't keep to one project, so its answer can't be put under one. Call it on its own instead." },
    ])
    expect(textOf(compared)).not.toContain(SECRET_RECORD)

    // The products' own tools carry the same names on every answer.
    expect(dataOf(await ask("mentat_list_work_items", { request: { projectId: WORKBENCH } })))
      .toEqual({ product: "Mentat", project: "Workbench", outcome: "answered", answer: { records: SEGMENTS } })
    expect(dataOf(await ask("fuseki_get_work_item", { request: { referenceCode: "KWB-5" } })))
      .toEqual({ product: "Fuseki", project: "Workbench", outcome: "answered", answer: { records: NOTES } })

    expect(dataOf(await ask("mentat_get_history", { request: { projectId: WORKBENCH, recordId: "1" } })))
      .toEqual({ product: "Mentat", outcome: "answered", answer: { records: ["A record of another project"] } })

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

test("#22 an agent without access to one product still gets the other, and two projects with one name need a choice", async ({ computer, products, start }) => {
  products.mentat.projects = [{ id: "a1", name: "Launch", records: ["one"] }, { id: "b2", name: "launch", records: ["two"] }]
    .map((project, index) => ({ ...project, id: `${index + 1}`.repeat(8) + "-1111-4111-8111-111111111111" }))
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [SECRET_RECORD] }]
  const [claude] = AGENTS
  const { window } = await connectAgent({ computer, products, start }, claude, ["mentat"])
  const ask = (tool: string, input?: object) => computer.ask("claude", tool, input)
  const names = async () => (await computer.ask("claude")).tools?.map(({ name }) => name) ?? []

  expect(dataOf<Sources>(await ask("list_sources")).sources).toMatchObject([
    { product: "Mentat", outcome: "ready" }, { product: "Fuseki", outcome: "notConnected", reason: NOT_CONNECTED },
  ])
  expect((await names()).filter(name => name.startsWith("fuseki_"))).toEqual([])
  const { sources } = dataOf<Sources>(await ask("compare", { sources: [
    { product: "Fuseki", project: "Workbench", tool: "fuseki_list_work_items" },
    { product: "Mentat", project: "Launch", tool: "mentat_list_work_items" },
    { product: "Mentat", project: products.mentat.projects[1]?.id, tool: "mentat_list_work_items" },
  ] }))
  expect(sources).toMatchObject([
    { product: "Fuseki", project: "Workbench", outcome: "notConnected", reason: NOT_CONNECTED },
    { product: "Mentat", project: "Launch", outcome: "ambiguous", choices: [{ name: "Launch" }, { name: "launch" }] },
    { product: "Mentat", project: "launch", outcome: "answered", answer: { records: ["two"] } },
  ])
  const direct = await ask("fuseki_list_work_items", { request: { projectKey: "KWB" } })
  expect(direct.isError).toBe(true)
  expect(textOf(direct)).not.toContain(SECRET_RECORD)
  expect(dataOf(direct)).toMatchObject({ product: "Fuseki", project: "KWB", outcome: "notConnected", reason: NOT_CONNECTED })

  // The agent ends with the window, and its access to the product ends on the way. The tools of the other stay.
  products.mentat.agent = "forbidden"
  expect(dataOf(await ask("mentat_list_work_items", { request: { projectId: products.mentat.projects[0]?.id } }))).toMatchObject({ outcome: "denied", reason: "Access denied" })
  await expect(window.locator(".status")).toContainText("Claude Code ready")
})

test("#22 no tool beside the reads and ordinary changes is offered or runs", async ({ computer, products, start }) => {
  products.mentat.projects = [{ id: WORKBENCH, name: "Workbench", records: SEGMENTS }]
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: NOTES }]
  const [, codex] = AGENTS
  await connectAgent({ computer, products, start }, codex, ["mentat", "fuseki"])
  const tools = (await computer.ask("codex")).tools?.map(({ name }) => name) ?? []
  expect(tools).toEqual(expect.arrayContaining(["read_page", "compare", "mentat_add_entry", "fuseki_list_projects"]))
  expect(tools.filter(name => name.startsWith("benevox_"))).toEqual([])
  const before = products.mentat.calls.length + products.fuseki.calls.length
  for (const name of ["mentat_delete_goal", "mentat_retire_entry", "mentat_start_run", "mentat_create_routine", "mentat_purge", "mentat_get_access_token", "fuseki_start_change_set", "fuseki_close_sprint"]) {
    expect(tools).not.toContain(name)
    const answer = await computer.ask("codex", name, { request: { projectId: WORKBENCH, projectKey: "KWB" } })
    expect(answer.isError).toBe(true)
    expect(textOf(answer)).toContain(`An agent can't use ${name.replace(/^[a-z]+_/, "")} of`)
  }
  const sent = [...products.mentat.calls, ...products.fuseki.calls].slice(0)
  expect(sent.length).toBeGreaterThanOrEqual(before)
  expect(sent.flatMap(({ tool }) => tool ?? []).filter(tool => /delete|retire|purge|close|routine$|token|start_/.test(tool))).toEqual([])

  // An ordinary change goes through once, with the name of its project.
  expect(dataOf(await computer.ask("codex", "fuseki_create_work_item", { request: { projectKey: "KWB", title: "KWB-5 test" } })))
    .toEqual({
      product: "Fuseki", project: "Workbench", outcome: "answered", webUrl: "https://fuseki.dev/dashboard/items/KWB-1",
      answer: { body: { referenceCode: "KWB-1", title: "KWB-5 test" }, version: 1 },
    })
  expect(products.fuseki.changed).toEqual(["KWB-5 test"])
})

test("#22 a delete goes through at once, without a question of Workbench, and the console lists no record that is gone", async ({ computer, products, start }) => {
  const entry = "33333333-3333-4333-8333-333333333333"
  products.mentat.projects = [{ id: WORKBENCH, name: "Workbench", records: [] }]
  products.mentat.records.set(entry, { title: "Old", revision: 12 })
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
  products.fuseki.records.set("KWB-7", { title: "Old item" })
  const [claude] = AGENTS
  const { window } = await connectAgent({ computer, products, start }, claude, ["mentat", "fuseki"])
  const { tools = [] } = await computer.ask(claude.command)
  // What the agent's own question to the member goes by.
  const marked = tools.filter(({ annotations }) => annotations?.destructiveHint).map(({ name }) => name)
  expect(marked).toEqual(["click", "mentat_delete_entry", "fuseki_delete_work_item"])
  expect(dataOf(await computer.ask(claude.command, "mentat_delete_entry", { request: { projectId: WORKBENCH, entryId: entry, canvasVersion: 12 } })))
    .toEqual({ product: "Mentat", project: "Workbench", outcome: "answered", answer: { canvasVersion: 13 } })
  expect(dataOf(await computer.ask(claude.command, "fuseki_delete_work_item", { request: { referenceCode: "KWB-7" } })))
    .toMatchObject({ product: "Fuseki", project: "Workbench", outcome: "answered", answer: { body: { referenceCode: "KWB-7" } } })
  expect([products.mentat.records.all, products.fuseki.records.all]).toEqual([[], []])
  await expect(window.getByRole("list", { name: "Changes" })).toHaveCount(0)
})

test("#22 access survives a session and a Workbench that end while it is renewed", async ({ computer, products, start }) => {
  products.mentat.projects = [{ id: WORKBENCH, name: "Workbench", records: SEGMENTS }]
  // Every use renews the access, and each renewal makes the one before it worthless.
  products.mentat.expiresIn = 1
  const [claude] = AGENTS
  const { app, window } = await connectAgent({ computer, products, start }, claude, ["mentat"])
  products.server.slow = { match: /mentat.*\/token$/, milliseconds: 3000 }
  // A use that comes while a renewal is on its way waits for that one instead of asking again.
  const renew = async () => {
    void computer.ask("claude", "list_sources").catch(() => undefined)
    await expect.poll(() => products.server.pending).toHaveLength(1)
  }
  await renew()
  await window.getByRole("region", { name: "Claude Code terminal" }).getByRole("textbox").focus()
  await window.keyboard.type("exit\r")
  await expect(window.getByRole("heading", { name: "Session ended" })).toBeVisible()
  await window.getByRole("button", { name: "Settings" }).click()
  await row(window, "mentat").getByRole("button", { name: "Test" }).click()
  await expect(row(window, "mentat")).toContainText(/Ready.*Test/)

  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await window.getByRole("button", { name: "Start session" }).click()
  await expect(screen(window, "Claude Code terminal")).toContainText("> ")
  await renew()
  await leave(app)
  products.server.slow = undefined
  const again = await start()
  await products.serveAgents(again.app)
  await products.serve(again.app, "mentat")
  await again.window.getByRole("button", { name: "Settings" }).click()
  await row(again.window, "mentat").getByRole("button", { name: /Test|Retry/ }).click()
  await expect(row(again.window, "mentat")).toContainText(/Ready.*Test/)
})
