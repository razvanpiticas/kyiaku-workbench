import { writeFile } from "node:fs/promises"

import type { ElectronApplication, Page } from "@playwright/test"

import { AGENTS, dataOf, textOf } from "../e2e/agent-session.ts"
import { expect, openSettings, screen, test } from "../e2e/workbench.ts"
import type { ToolReply } from "../fixtures/computer.ts"
import { LIVE_PRODUCTS } from "./accounts.ts"
import { answerOf, mentatEntry, mentatProject, refuseCookies, refuseServiceWrites, signInTo, siteOf } from "./steps.ts"

test.use({ network: true })

const ROUNDS = Number(process.env["WORKBENCH_ROUNDS"] ?? 10)
const [MENTAT, FUSEKI, BENEVOX] = LIVE_PRODUCTS

interface Seen { readonly kind: string, readonly of: string, readonly at: number }
interface Sent { readonly id: number, readonly name: string, readonly page: boolean, readonly start: number, end?: number }
interface Span { readonly from: number, readonly to: number }

/** Notes in a page what appears there and when. All clocks here are the one of this computer. */
function watchPage(): void {
  const noted = globalThis as unknown as { seen?: Seen[] }
  if (noted.seen) return
  const seen: Seen[] = noted.seen = [{ kind: "document", of: location.pathname, at: Math.round(performance.timeOrigin) }]
  let records = new Set<string>()
  new MutationObserver(changes => {
    const at = Date.now()
    const now = new Set([...document.querySelectorAll("[data-entity]")].map(element => element.getAttribute("data-entity") ?? ""))
    for (const entity of now) if (!records.has(entity)) seen.push({ kind: "record", of: entity, at })
    records = now
    for (const { target, type, attributeName } of changes) {
      if (type === "attributes" && attributeName === "data-state" && target instanceof Element && target.matches("[data-slot=sidebar]")) seen.push({ kind: "sidebar", of: target.getAttribute("data-state") ?? "", at })
    }
    const title = document.querySelector("[data-entity] h1")?.textContent
    if (title && title !== seen.findLast(({ kind }) => kind === "title")?.of) seen.push({ kind: "title", of: title, at })
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-state", "data-entity"] })
  document.addEventListener("input", ({ target }) => seen.push({ kind: "input", of: (target as HTMLInputElement).value, at: Date.now() }), true)
}

/** Notes every request of the sites and of Workbench to the products, up to the first byte of its answer. */
async function watchNetwork(app: ElectronApplication): Promise<() => Promise<Sent[]>> {
  await app.evaluate(({ session }, partitions) => {
    const sent: Sent[] = []
    Object.assign(globalThis, { sent })
    for (const partition of partitions) {
      const { webRequest } = session.fromPartition(partition)
      webRequest.onSendHeaders(({ id, method, url, webContentsId }) => {
        const { host, pathname } = new URL(url)
        sent.push({ id, name: `${method} ${host}${pathname}`, page: webContentsId !== undefined, start: Date.now() })
      })
      const end = ({ id }: { id: number }) => {
        const one = sent.findLast(request => request.id === id)
        if (one) one.end ??= Date.now()
      }
      // Workbench listens for the end and the failure of requests itself, and a session has one listener for each.
      webRequest.onResponseStarted(end)
    }
  }, [...LIVE_PRODUCTS.map(({ id }) => `persist:${id}`), "product-tools"])
  return () => app.evaluate(() => (globalThis as unknown as { sent: Sent[] }).sent)
}

/** Milliseconds of the span in which at least one request waited for its answer. */
function waited(requests: readonly Sent[], { from, to }: Span): number {
  let [total, until] = [0, from]
  for (const { start, end = start } of [...requests].sort((one, other) => one.start - other.start)) {
    const [begin, stop] = [Math.max(start, until), Math.min(end, to)]
    if (stop > begin) {
      total += stop - begin
      until = stop
    }
  }
  return total
}

interface Sample { readonly name: string, readonly seen: number, readonly answer: number, readonly workbench: number, readonly site: number, readonly network: number, readonly detail: string }

/** How Workbench moves the site to another page: the sites' navigation contract where the page publishes it, else the router. */
const wayOf = async (site: Page) =>
  await site.evaluate(() => document.documentElement.getAttribute("data-kyiaku-navigation") === "1") ? "navigation contract" : "router or new page"

const median = (values: readonly number[]) => [...values].sort((one, other) => one - other)[Math.floor(values.length / 2)] ?? Number.NaN

test("how long everything takes that an agent does on the live sites", async ({ computer, start }) => {
  test.setTimeout(1_800_000)
  if (!MENTAT || !FUSEKI || !BENEVOX) throw new Error("A product is missing")
  const [agent] = AGENTS
  const note = (type: string, description: string) => test.info().annotations.push({ type, description })
  await computer.install(agent.command, { version: agent.version, signedIn: true })
  const { app, window } = await start()
  await refuseServiceWrites(app, LIVE_PRODUCTS, /^(PUT gateway\.mentat\.business\/business-intelligence\/me\/selection|PATCH gateway\.fuseki\.dev\/projectmanagement\/work-items\/[\w-]+)$/)
  const requests = await watchNetwork(app)
  const ask = (tool: string, input?: object) => computer.ask(agent.command, tool, input)
  await window.getByRole("radio", { name: agent.name }).click()
  await window.getByRole("button", { name: "Set up later" }).click()
  await signInTo(app, window, LIVE_PRODUCTS)
  await openSettings(window)
  await window.getByRole("button", { name: "Continue" }).click()
  for (const product of LIVE_PRODUCTS) {
    await window.getByRole("button", { name: product.label, exact: true }).click()
    await refuseCookies(await siteOf(app, product))
  }
  await expect(screen(window, `${agent.name} terminal`)).toContainText("> ")

  const sites = { mentat: await siteOf(app, MENTAT), fuseki: await siteOf(app, FUSEKI), benevox: await siteOf(app, BENEVOX) }
  type Id = keyof typeof sites
  for (const site of Object.values(sites)) {
    await site.addInitScript(watchPage)
    await site.evaluate(watchPage)
  }
  /** The window draws its half of the line as soon as the outline stands on the page. */
  await window.evaluate(() => {
    const lines: number[] = []
    Object.assign(globalThis, { lines })
    self.workbench.subscribe(event => { if (event.type === "trace" && event.trace) lines.push(Date.now()) })
  })
  const lines = () => window.evaluate(() => (globalThis as unknown as { lines: number[] }).lines)
  const seenIn = (site: Page) => site.evaluate(() => (globalThis as unknown as { seen: Seen[] }).seen)

  const samples: Sample[] = []
  /** `drawn` is when the site had done its part, and `shown` when the member saw the result. */
  const add = async (name: string, replies: readonly ToolReply[], shown: number, drawn: number, own: number | undefined) => {
    const [first, last] = [replies[0], replies.at(-1)]
    if (!first || !last) throw new Error("Nothing was asked")
    const span = { from: first.asked, to: Math.max(shown, first.asked) }
    const all = (await requests()).filter(({ start, end = start }) => end >= span.from && start <= span.to)
    const pages = all.filter(({ page }) => page)
    const asks = all.filter(({ page }) => !page)
    // The site's own part begins with its first request, and ends when it drew what the member waits for.
    const site = { from: Math.max(span.from, Math.min(...pages.map(({ start }) => start), own ?? Infinity, drawn)), to: Math.min(Math.max(drawn, span.from), span.to) }
    const network = waited(all, span)
    const inSite = Math.max(0, site.to - site.from - waited(all, site))
    const total = span.to - span.from
    samples.push({
      name, seen: total, answer: last.answered - first.asked, network, site: inSite, workbench: Math.max(0, total - network - inSite),
      detail: `Workbench's own requests waited ${waited(asks, span)} ms; page requests ${pages.length}; after the site was done ${span.to - Math.min(drawn, span.to)} ms`,
    })
  }
  const outlined = async (named: string, id: Id, entity: string, webUrl: string) => {
    const name = `${named} (${await wayOf(sites[id])})`
    const before = (await lines()).length
    const reply = await ask("show", { webUrl })
    expect(reply.isError, textOf(reply)).toBeFalsy()
    await expect.poll(async () => (await lines()).length).toBeGreaterThan(before)
    const at = (await lines())[before] ?? Number.NaN
    const record = (await seenIn(sites[id])).findLast(({ kind, of, at: when }) => kind === "record" && of === entity && when <= at + 5)
    await add(name, [reply], at, Math.max(record?.at ?? reply.asked, reply.asked), undefined)
    // The sites go on loading for a moment, and the next one shouldn't pay for this one.
    await window.waitForTimeout(1500)
  }
  const handleIn = async (pattern: string) => {
    let reply = await ask("read_page")
    // A site that draws itself anew right now can't be read for a moment, and the agent is told to read it again.
    for (let again = 0; again < 3 && textOf(reply).startsWith("The page couldn't be used."); again += 1) {
      await window.waitForTimeout(1000)
      reply = await ask("read_page")
    }
    const handle = new RegExp(`\\[(e\\d+-\\d+) ${pattern}`).exec(dataOf<{ text: string }>(reply).text)?.[1]
    if (handle === undefined) throw new Error(`No ${pattern} in ${dataOf<{ text: string }>(reply).text.slice(0, 3000)}`)
    return { reply, handle }
  }

  const { sources: [, listed] } = dataOf<{ sources: { projects?: { id: string, name: string }[] }[] }>(await ask("list_sources", { search: "Harness" }))
  const project = listed?.projects?.find(({ name }) => name.startsWith("Harness "))
  if (!project) throw new Error("The test organisation has no test project")
  const stamp = new Date().toISOString()
  const codes: string[] = []
  const entries: { id: string, webUrl: string, canvasVersion: number, project: string }[] = []
  const item = (code: string) => `https://fuseki.dev/dashboard/items/${code}`
  try {
    for (const part of ["one", "two"]) {
      const created = await answerOf<{ body: { referenceCode: string } }>(ask("fuseki_create_work_item", { request: { projectKey: project.id, title: `KWB-5 test ${stamp} ${part}` } }))
      codes.push(created.body.referenceCode)
      note("created in Fuseki", created.body.referenceCode)
    }
    const own = await mentatProject(ask, note)
    for (const part of ["one", "two"]) {
      const entry = await mentatEntry(ask, own, `KWB-5 test ${stamp} ${part}`)
      entries.push({ ...entry, project: own.id })
      note("created in Mentat", entry.title)
    }
    const [one, two] = codes
    const [first, second] = entries
    if (one === undefined || two === undefined || !first || !second) throw new Error("Nothing was created")
    await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio/videos?view=table&channel=all" })
    const rows = sites.benevox.locator("tr[data-entity]")
    await expect(rows.nth(3)).toBeVisible()
    const videos = [await rows.nth(2).getAttribute("data-entity") ?? "", await rows.nth(3).getAttribute("data-entity") ?? ""]
    const video = (id: string) => `https://benevox.dev/dashboard/studio/videos/${id}`

    const records: Record<Id, readonly (readonly [string, string])[]> = {
      fuseki: codes.map(code => [code, item(code)] as const),
      mentat: entries.map(({ id, webUrl }) => [id, webUrl] as const),
      benevox: videos.map(id => [id, video(id)] as const),
    }
    for (const id of ["fuseki", "mentat", "benevox"] as const) {
      const [a, b] = records[id]
      if (!a || !b) throw new Error("Too few records")
      await ask("show", { webUrl: b[1] })
      await window.waitForTimeout(2000)
      for (let round = 0; round < ROUNDS; round += 1) await outlined(`open a record, same site: ${id}`, id, ...(round % 2 ? b : a))
    }
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const id of ["fuseki", "mentat", "benevox"] as const) {
        const record = records[id][round % 2]
        if (record) await outlined(`open a record, other site's tab: ${id}`, id, ...record)
      }
    }
    await ask("show", { webUrl: item(one) })
    await window.waitForTimeout(2000)
    for (let round = 0; round < ROUNDS; round += 1) await outlined("outline the record that is on screen", "fuseki", one, item(one))

    // The record's own page, and not the dialog that the site's own navigation opens it in.
    await ask("navigate", { webUrl: item(one) })
    await expect(sites.fuseki.locator(`[data-entity="${one}"]`).first()).toBeVisible()
    await window.waitForTimeout(2000)
    for (let round = 0; round < ROUNDS; round += 1) {
      const reply = await ask("read_page")
      expect(reply.isError).toBeFalsy()
      await add("read the page", [reply], reply.answered, reply.asked, reply.asked)
    }
    note("length of a reading", String(textOf(await ask("read_page")).length))

    for (let round = 0; round < ROUNDS; round += 1) {
      const { handle } = await handleIn("button \"Toggle Sidebar\"")
      const reply = await ask("click", { handle })
      expect(reply.isError, textOf(reply)).toBeFalsy()
      const at = (await seenIn(sites.fuseki)).find(({ kind, at: when }) => kind === "sidebar" && when >= reply.asked)?.at ?? Number.NaN
      await add("click", [reply], at, at, at)
    }

    const titleSeen = async (title: string) => {
      await expect.poll(async () => (await seenIn(sites.fuseki)).some(({ kind, of }) => kind === "title" && of === title)).toBe(true)
      return (await seenIn(sites.fuseki)).find(({ kind, of }) => kind === "title" && of === title)?.at ?? Number.NaN
    }
    for (let round = 0; round < ROUNDS; round += 1) {
      const title = `KWB-5 test ${stamp} round ${round}`
      const replies: ToolReply[] = []
      const use = async (pattern: string, tool: string, input: object = {}) => {
        const { reply, handle } = await handleIn(pattern)
        const used = await ask(tool, { handle, ...input })
        expect(used.isError, textOf(used)).toBeFalsy()
        replies.push(reply, used)
      }
      await use("button \"Title", "click")
      await use("field \"Title", "type", { text: title })
      await use("button \"Toggle Sidebar\"", "click")
      const at = await titleSeen(title)
      // Between two calls the test itself needs a moment, which a real agent spends on thinking.
      const idle = replies.slice(1).reduce((sum, { asked }, index) => sum + asked - (replies[index]?.answered ?? asked), 0)
      const spent = at - (replies[0]?.asked ?? at) - idle
      samples.push({ name: "change a field on the page, a call for each step", seen: spent, answer: spent, network: 0, site: 0, workbench: spent, detail: `${replies.length} calls, the pauses between them left out` })
      await window.waitForTimeout(1500)
    }
    const tools = (await computer.ask(agent.command)).tools?.map(({ name }) => name) ?? []
    if (tools.includes("act")) {
      for (let round = 0; round < ROUNDS; round += 1) {
        const title = `KWB-5 test ${stamp} in one call ${round}`
        const reply = await ask("act", { steps: [{ action: "click", name: `Title of ${one}` }, { action: "type", name: `Title of ${one}`, text: title, enter: true }] })
        expect(reply.isError, textOf(reply)).toBeFalsy()
        const at = await titleSeen(title)
        await add("change a field on the page, in one call", [reply], at, at, reply.asked)
        await window.waitForTimeout(1500)
      }
      const words = `KWB-5 test ${stamp} in one call ${ROUNDS - 1}`
      for (let round = 0; round < ROUNDS; round += 1) {
        const style = ["highlight", "underline", "outline"][round % 3]
        const reply = await ask("mark", { text: words, style, nth: 1 })
        expect(dataOf<{ marks?: string[] }>(reply).marks, textOf(reply)).toHaveLength(1)
        await add(`mark words: ${style ?? ""}`, [reply], reply.answered, reply.asked, reply.asked)
        const named = await ask("mark", { name: "Toggle Sidebar", style: "underline", nth: 1 })
        expect(dataOf<{ marks?: string[] }>(named).marks, textOf(named)).toHaveLength(1)
        await add("mark a control by its name", [named], named.answered, named.asked, named.asked)
        const removed = await ask("unmark")
        await add("take the marks away", [removed], removed.answered, removed.asked, removed.asked)
      }
    }
    for (let round = 0; round < ROUNDS; round += 1) {
      const { version } = await answerOf<{ version: number }>(ask("fuseki_get_work_item", { request: { referenceCode: two } }))
      const way = await wayOf(sites.fuseki)
      const before = (await lines()).length
      const title = `KWB-5 test ${stamp} by tool ${round}`
      const reply = await ask("fuseki_update_work_item", { request: { referenceCode: two, expectedVersion: version, title } })
      expect(reply.isError, textOf(reply)).toBeFalsy()
      await expect.poll(async () => (await lines()).length).toBeGreaterThan(before)
      const at = (await lines())[before] ?? Number.NaN
      const record = (await seenIn(sites.fuseki)).findLast(({ kind, of, at: when }) => kind === "record" && of === two && when <= at + 5)
      await add(`change a record with the product's tool, until it is outlined (${way})`, [reply], at, Math.max(record?.at ?? reply.asked, reply.asked), undefined)
      await window.waitForTimeout(1500)
    }

    await ask("navigate", { webUrl: "https://benevox.dev/dashboard/studio/videos?view=table&channel=all" })
    await expect(rows.first()).toBeVisible()
    for (let round = 0; round < ROUNDS; round += 1) {
      const type = async () => ask("type", { handle: (await handleIn("field \"Search\"")).handle, text: `round ${round}` })
      let reply = await type()
      // The list draws itself anew while videos are read, and then the agent is told to read the page again.
      for (let again = 0; again < 3 && textOf(reply).startsWith("The page changed since it was read."); again += 1) reply = await type()
      expect(reply.isError, textOf(reply)).toBeFalsy()
      const at = (await seenIn(sites.benevox)).find(({ kind, of, at: when }) => kind === "input" && of === `round ${round}` && when >= reply.asked)?.at ?? Number.NaN
      await add("type into a field", [reply], at, at, at)
    }
  } finally {
    for (const code of codes) await answerOf(ask("fuseki_delete_work_item", { request: { referenceCode: code } }))
    for (const { id, project: projectId } of entries) {
      const { canvasVersion } = await answerOf<{ canvasVersion: number }>(ask("mentat_get_entry", { request: { projectId, entryId: id } }))
      await answerOf(ask("mentat_delete_entry", { request: { projectId, canvasVersion, entryId: id } }))
    }
    const table = [...new Set(samples.map(({ name }) => name))].map(name => {
      const own = samples.filter(sample => sample.name === name)
      const of = (pick: (sample: Sample) => number) => `${median(own.map(pick))} / ${Math.max(...own.map(pick))}`
      return [name, own.length, of(({ seen }) => seen), of(({ answer }) => answer), of(({ workbench }) => workbench), of(({ site }) => site), of(({ network }) => network)].join(" | ")
    })
    console.log(["what | times | on screen, median / worst ms | answered | Workbench | site | network", ...table].join("\n"))
    await writeFile(process.env["WORKBENCH_SAMPLES"] ?? test.info().outputPath("samples.json"), JSON.stringify(samples, undefined, 1))
  }
})
