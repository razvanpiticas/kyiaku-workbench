import type { Failure, Result } from "@workbench/contracts"
import { expect, test, vi } from "vitest"

import { AccountNews } from "./account-news.ts"
import { Compare, MAX_PROJECTS, type OpenSource, type ProductSource, type SourceAnswer, type SourceProject } from "./compare.ts"

const signal = new AbortController().signal
const denied: Failure = { code: "denied", reason: "Fuseki doesn't let member@example.test in", recovery: "review" }
const offline: Failure = { code: "offline", reason: "Connection failed. Fuseki didn't answer.", recovery: "retry" }
const ME = { id: "1", name: "me@example.test" }

/** A source with a tool that lists one project's records, one that goes by another id, and one that changes something. */
function source(label: string, projects: Result<SourceProject[]>, answer: SourceAnswer = { refused: false, answer: `${label} records` }) {
  const read = vi.fn<OpenSource["read"]>(() => Promise.resolve(answer))
  const visited = { account: ME }
  const built: ProductSource = {
    label,
    visit: async (_signal, work) => projects.ok
      ? { ok: true, value: { account: visited.account, value: await work({
        projects: () => Promise.resolve(projects.value),
        reads: tool => Promise.resolve(tool === "list" || tool === "by_id"),
        projectOf: (_tool, args) => typeof args["project"] === "string" ? args["project"] : undefined,
        argumentsFor: (tool, { id }, request) => ({ ...(tool !== "by_id" && { project: id }), ...request }),
        read,
      }) } }
      : projects,
  }
  return { source: built, read, visited }
}
const comparing = (...sources: readonly { readonly source: ProductSource }[]) => new Compare(sources.map(({ source: built }) => built), new AccountNews())
const shop = { ok: true as const, value: [{ id: "S", name: "Shop" }] }
const ask = (product: string, project = "Shop", tool = "list", request = {}) => ({ product, project, tool, request })

test("each source answers under its own product and project, and one refusal leaves the others alone", async () => {
  const mentat = source("Mentat", shop)
  const fuseki = source("Fuseki", { ok: false, error: denied })
  const compare = comparing(mentat, fuseki)
  const answers = await compare.read([ask("Mentat"), ask("Fuseki", "Secret plans"), ask("mentat", "s")], signal)
  expect(answers).toEqual([
    { product: "Mentat", project: "Shop", outcome: "answered", answer: "Mentat records" },
    // The reason is always the same short one, so it can't carry anything about the product or the account.
    { product: "Fuseki", project: "Secret plans", outcome: "denied", reason: "Access denied" },
    { product: "Mentat", project: "Shop", outcome: "answered", answer: "Mentat records" },
  ])
  expect(mentat.read).toHaveBeenCalledWith("list", { project: "S" })
  expect(fuseki.read).not.toHaveBeenCalled()
  expect(await compare.list({}, signal)).toEqual([
    { product: "Mentat", outcome: "ready", projects: shop.value }, { product: "Fuseki", outcome: "denied", reason: "Access denied" },
  ])
})

test("a product without a sign-in says so in full, and never that it refused somebody", async () => {
  const signedOut: Failure = { code: "invalid", reason: "Nobody is signed in to Fuseki. The member can sign in on its tab.", recovery: "signIn" }
  const compare = comparing(source("Mentat", shop), source("Fuseki", { ok: false, error: signedOut }))
  expect(await compare.list({}, signal)).toMatchObject([{ outcome: "ready" }, { product: "Fuseki", outcome: "signedOut", reason: signedOut.reason }])
  expect(await compare.read([ask("Mentat"), ask("Fuseki")], signal)).toMatchObject([{ outcome: "answered" }, { outcome: "signedOut", reason: signedOut.reason }])
})

test("a switch of the account is told once, with the first answer of the new one", async () => {
  const mentat = source("Mentat", shop)
  const compare = comparing(mentat, source("Fuseki", shop))
  expect((await compare.read([ask("Mentat"), ask("Fuseki")], signal)).map(({ notice }) => notice)).toEqual([undefined, undefined])
  mentat.visited.account = { id: "2", name: "other@example.test" }
  const notice = expect.stringMatching(/^The member switched the Mentat account in Workbench from me@example\.test to other@example\.test\./)
  expect(await compare.read([ask("Mentat"), ask("Fuseki")], signal)).toEqual([
    { notice, product: "Mentat", project: "Shop", outcome: "answered", answer: "Mentat records" },
    { product: "Fuseki", project: "Shop", outcome: "answered", answer: "Fuseki records" },
  ])
  expect((await compare.list({}, signal))[0]).not.toHaveProperty("notice")
})

test("a long list of projects is cut short, leaves closed ones out and says so", async () => {
  const many = Array.from({ length: 2996 }, (_, index) => ({ id: `P${index}`, name: `Harness ${index}`, ...(index % 2 === 1 && { closed: true as const }) }))
  const listed = async (search?: string) => {
    const [listing] = await comparing(source("Fuseki", { ok: true, value: many })).list(search === undefined ? {} : { search }, signal)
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
  expect(await comparing(source("Fuseki", shop)).list({}, signal)).toEqual([{ product: "Fuseki", outcome: "ready", projects: shop.value }])
})

test("two projects with one name say which of them is closed", async () => {
  const twice = [{ id: "A", name: "Launch", closed: true as const }, { id: "B", name: "Launch" }]
  const compare = comparing(source("Mentat", { ok: true, value: twice }))
  expect(await compare.read([ask("Mentat", "Launch")], signal)).toMatchObject([{ outcome: "ambiguous", choices: twice }])
  // An old project can still be read by its id.
  expect(await compare.read([ask("Mentat", "A")], signal)).toMatchObject([{ project: "Launch", outcome: "answered" }])
})

test("a lost connection and the product's own refusal are never called denied", async () => {
  const compare = comparing(
    source("Mentat", shop, { refused: true, answer: { code: "NOT_FOUND" } }),
    source("Fuseki", { ok: false, error: offline }),
  )
  expect(await compare.read([ask("Mentat"), ask("Fuseki")], signal)).toEqual([
    { product: "Mentat", project: "Shop", outcome: "refused", answer: { code: "NOT_FOUND" } },
    { product: "Fuseki", project: "Shop", outcome: "failed", reason: offline.reason },
  ])
})

test("a name that fits several projects needs the member's choice, and an id never does", async () => {
  const twice = [{ id: "A", name: "Launch" }, { id: "B", name: "launch" }, { id: "launch", name: "Other" }]
  const named = source("Mentat", { ok: true, value: twice.slice(0, 2) })
  expect(await comparing(named).read([ask("Mentat", "Launch")], signal)).toMatchObject([{ outcome: "ambiguous", choices: twice.slice(0, 2) }])
  expect(named.read).not.toHaveBeenCalled()
  const exact = source("Mentat", { ok: true, value: twice })
  expect(await comparing(exact).read([ask("Mentat", "launch")], signal)).toMatchObject([{ project: "Other", outcome: "answered" }])
})

test("comparing only reads, and never under the name of another project", async () => {
  const mentat = source("Mentat", shop)
  const compare = comparing(mentat)
  expect(await compare.read([
    ask("Mentat", "Shop", "update"), ask("Mentat", "Shop", "mentat_list"), ask("Mentat", "Shop", "list", { project: "Elsewhere" }),
    ask("Mentat", "Gone"), ask("Benevox"),
  ], signal)).toMatchObject([{ outcome: "failed" }, { outcome: "failed" }, { outcome: "failed" }, { outcome: "missing" }, { outcome: "missing" }])
  expect(mentat.read).not.toHaveBeenCalled()
})

test("a tool that says nothing about its project isn't read under one", async () => {
  const mentat = source("Mentat", shop)
  const compare = comparing(mentat)
  expect(await compare.read([ask("Mentat", "Shop", "by_id", { sprint: "of another project" })], signal)).toEqual([
    { product: "Mentat", project: "Shop", outcome: "failed", reason: "by_id doesn't keep to one project, so its answer can't be put under one. Call it on its own instead." },
  ])
  expect(mentat.read).not.toHaveBeenCalled()
})
