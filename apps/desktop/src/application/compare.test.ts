import type { Failure, Result } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { Compare, MAX_PROJECTS, type ProductSource, type SourceAnswer, type SourceProject } from "./compare.ts"

const signal = new AbortController().signal
const onSaved = vi.fn()
const denied: Failure = { code: "denied", reason: "agent@example.test may not use it", recovery: "connect" }
const offline: Failure = { code: "offline", reason: "Connection failed. Fuseki didn't answer.", recovery: "retry" }
const READ = { name: "list", description: "Lists", inputSchema: { type: "object" }, reads: true }
/** Reads by an id alone, or everything at once. */
const WHOLE = { name: "by_id", description: "Reads one", inputSchema: { type: "object" }, reads: true }
const CHANGE = { name: "update", description: "Changes", inputSchema: { type: "object" }, reads: false }

function source(product: string, projects: Result<SourceProject[]>, answer: Result<SourceAnswer> = { ok: true, value: { refused: false, answer: `${product} records` } }) {
  const call = vi.fn<ProductSource["call"]>(() => Promise.resolve(answer))
  const built: ProductSource = {
    product, label: product[0]?.toUpperCase() + product.slice(1),
    tools: () => Promise.resolve(projects.ok ? { ok: true, value: [READ, CHANGE, WHOLE] } : projects),
    projects: () => Promise.resolve(projects),
    projectName: id => Promise.resolve(projects.ok ? projects.value.find(project => project.id === id)?.name : undefined),
    projectOf: (_tool, args) => typeof args["project"] === "string" ? args["project"] : undefined,
    argumentsFor: ({ name }, { id }, request) => ({ ...(name !== WHOLE.name && { project: id }), ...request }),
    call,
  }
  return { source: built, call }
}
const shop = { ok: true as const, value: [{ id: "S", name: "Shop" }] }
const ask = (product: string, project = "Shop", tool = `${product.toLowerCase()}_list`, request = {}) => ({ product, project, tool, request })

test("each source answers under its own product and project, and one refusal leaves the others alone", async () => {
  const mentat = source("mentat", shop)
  const fuseki = source("fuseki", { ok: false, error: denied })
  const compare = new Compare([mentat.source, fuseki.source], onSaved)
  const answers = await compare.read([ask("Mentat"), ask("Fuseki", "Secret plans"), ask("mentat", "s")], signal)
  expect(answers).toEqual([
    { product: "Mentat", project: "Shop", outcome: "answered", answer: "mentat records" },
    // The reason is always the same short one, so it can't carry anything about the product or the account.
    { product: "Fuseki", project: "Secret plans", outcome: "denied", reason: "Access denied" },
    { product: "Mentat", project: "Shop", outcome: "answered", answer: "mentat records" },
  ])
  expect(mentat.call).toHaveBeenCalledWith("list", { project: "S" }, signal)
  expect(fuseki.call).not.toHaveBeenCalled()
  expect(await compare.list({}, signal)).toEqual([
    { product: "Mentat", outcome: "ready", projects: shop.value }, { product: "Fuseki", outcome: "denied", reason: "Access denied" },
  ])
})

test("an agent that was never connected hears so in full, and never that it was refused", async () => {
  const missing: Failure = { code: "invalid", reason: "The member hasn't connected Codex to Fuseki.", recovery: "connect" }
  const compare = new Compare([source("mentat", shop).source, source("fuseki", { ok: false, error: missing }, { ok: false, error: missing }).source], onSaved)
  expect(await compare.list({}, signal)).toMatchObject([{ outcome: "ready" }, { product: "Fuseki", outcome: "notConnected", reason: missing.reason }])
  expect(await compare.read([ask("Mentat"), ask("Fuseki")], signal)).toMatchObject([{ outcome: "answered" }, { outcome: "notConnected", reason: missing.reason }])
  expect(await compare.call("fuseki_list", {}, signal)).toMatchObject({ outcome: "notConnected", reason: missing.reason })
})

test("a long list of projects is cut short, leaves closed ones out and says so", async () => {
  const many = Array.from({ length: 2996 }, (_, index) => ({ id: `P${index}`, name: `Harness ${index}`, ...(index % 2 === 1 && { closed: true as const }) }))
  const listed = async (search?: string) => {
    const [listing] = await new Compare([source("fuseki", { ok: true, value: many }).source], onSaved).list(search === undefined ? {} : { search }, signal)
    return listing
  }
  const all = await listed()
  expect(all?.projects).toEqual(many.filter(({ closed }) => !closed).slice(0, MAX_PROJECTS))
  expect(all?.leftOut).toBe("1448 more active projects. Name one with search. 1498 closed projects.")

  expect(await listed("harness 4")).toMatchObject({ outcome: "ready", leftOut: expect.stringMatching(/^\d+ more active projects match\. Search for more of the name\. \d+ closed projects match\.$/) })
  // Every word counts, in any order, and an exact id or name comes first.
  expect((await listed("1992 HARNESS"))?.projects).toEqual([{ id: "P1992", name: "Harness 1992" }])
  expect((await listed("p2"))?.projects?.[0]).toEqual({ id: "P2", name: "Harness 2" })
  expect(await listed("Harness 2")).toMatchObject({ projects: expect.arrayContaining([{ id: "P2", name: "Harness 2" }]) })
  expect((await listed("harness 2"))?.projects?.[0]?.name).toBe("Harness 2")
  // A closed project is never hidden without a word, and what nobody has says nothing more.
  expect(await listed("Harness 1993")).toEqual({ product: "Fuseki", outcome: "ready", projects: [], leftOut: "1 closed project matches." })
  expect(await listed("Nowhere")).toEqual({ product: "Fuseki", outcome: "ready", projects: [] })
  expect(await new Compare([source("fuseki", shop).source], onSaved).list({}, signal)).toEqual([{ product: "Fuseki", outcome: "ready", projects: shop.value }])
})

test("two projects with one name say which of them is closed", async () => {
  const twice = [{ id: "A", name: "Launch", closed: true as const }, { id: "B", name: "Launch" }]
  const compare = new Compare([source("mentat", { ok: true, value: twice }).source], onSaved)
  expect(await compare.read([ask("Mentat", "Launch")], signal)).toMatchObject([{ outcome: "ambiguous", choices: twice }])
  // An old project can still be read by its id.
  expect(await compare.read([ask("Mentat", "A")], signal)).toMatchObject([{ project: "Launch", outcome: "answered" }])
})

test("a lost connection and the product's own refusal are never called denied", async () => {
  const compare = new Compare([
    source("mentat", shop, { ok: true, value: { refused: true, answer: { code: "NOT_FOUND" } } }).source,
    source("fuseki", shop, { ok: false, error: offline }).source,
  ], onSaved)
  expect(await compare.read([ask("Mentat"), ask("Fuseki")], signal)).toEqual([
    { product: "Mentat", project: "Shop", outcome: "refused", answer: { code: "NOT_FOUND" } },
    { product: "Fuseki", project: "Shop", outcome: "failed", reason: offline.reason },
  ])
})

test("a name that fits several projects needs the member's choice, and an id never does", async () => {
  const twice = [{ id: "A", name: "Launch" }, { id: "B", name: "launch" }, { id: "launch", name: "Other" }]
  const named = source("mentat", { ok: true, value: twice.slice(0, 2) })
  expect(await new Compare([named.source], onSaved).read([ask("Mentat", "Launch")], signal)).toMatchObject([{ outcome: "ambiguous", choices: twice.slice(0, 2) }])
  expect(named.call).not.toHaveBeenCalled()
  const exact = source("mentat", { ok: true, value: twice })
  expect(await new Compare([exact.source], onSaved).read([ask("Mentat", "launch")], signal)).toMatchObject([{ project: "Other", outcome: "answered" }])
})

test("comparing only reads, and never under the name of another project", async () => {
  const mentat = source("mentat", shop)
  const compare = new Compare([mentat.source], onSaved)
  expect(await compare.read([
    ask("Mentat", "Shop", "mentat_update"), ask("Mentat", "Shop", "list"), ask("Mentat", "Shop", "mentat_list", { project: "Elsewhere" }),
    ask("Mentat", "Gone"), ask("Benevox"),
  ], signal)).toMatchObject([{ outcome: "failed" }, { outcome: "failed" }, { outcome: "failed" }, { outcome: "missing" }, { outcome: "missing" }])
  expect(mentat.call).not.toHaveBeenCalled()
})

test("a tool that says nothing about its project isn't read under one, and still answers on its own", async () => {
  const mentat = source("mentat", shop)
  const compare = new Compare([mentat.source], onSaved)
  expect(await compare.read([ask("Mentat", "Shop", "mentat_by_id", { sprint: "of another project" })], signal)).toEqual([
    { product: "Mentat", project: "Shop", outcome: "failed", reason: "mentat_by_id doesn't keep to one project, so its answer can't be put under one. Call it on its own instead." },
  ])
  expect(mentat.call).not.toHaveBeenCalled()
  expect(await compare.call("mentat_by_id", { sprint: "1" }, signal)).toEqual({ product: "Mentat", outcome: "answered", answer: "mentat records" })
})

test("a product's own tools carry its name in front and name the project of every answer", async () => {
  const mentat = source("mentat", shop)
  const compare = new Compare([mentat.source, source("fuseki", { ok: false, error: offline }).source], onSaved)
  expect((await compare.tools(signal)).map(({ name, label }) => [name, label])).toEqual([["mentat_list", "Mentat"], ["mentat_update", "Mentat"], ["mentat_by_id", "Mentat"]])
  expect(await compare.call("mentat_update", { project: "S" }, signal)).toEqual({ product: "Mentat", project: "Shop", outcome: "answered", answer: "mentat records" })
  expect(await compare.call("mentat_list", { project: "X" }, signal)).toMatchObject({ project: "X" })
  expect(await compare.call("mentat_list", {}, signal)).not.toHaveProperty("project")
  expect([compare.has("mentat_anything"), compare.has("benevox_list")]).toEqual([true, false])
})

test("only a change that the product confirmed is reported, once, under its project", async () => {
  const saved = { webUrl: "https://fuseki.dev/dashboard/items/S-1", title: "Same title", verb: "Updated", fields: ["title"] }
  const confirmed = source("fuseki", shop, { ok: true, value: { refused: false, answer: "stored", saved } })
  const compare = new Compare([confirmed.source], onSaved)
  expect(await compare.call("fuseki_update", { project: "S" }, signal))
    .toEqual({ product: "Fuseki", project: "Shop", outcome: "answered", answer: "stored", webUrl: saved.webUrl })
  expect(onSaved).toHaveBeenCalledExactlyOnceWith({ ...saved, project: "Shop" })

  onSaved.mockClear()
  for (const answer of [{ ok: true as const, value: { refused: true, answer: "no" } }, { ok: false as const, error: offline }]) {
    const other = new Compare([source("fuseki", shop, answer).source], onSaved)
    expect(await other.call("fuseki_update", { project: "S" }, signal)).not.toHaveProperty("webUrl")
  }
  expect(onSaved).not.toHaveBeenCalled()
})
