import type { Computer } from "../fixtures/computer.ts"
import { AGENTS, connectAgent, dataOf, openSite, textOf, type TestAgent } from "./agent-session.ts"
import { acrossLine, areDrawn, changes, expectLine, expectNoLine, MARK_WAIT_MS, messages, path } from "./line.ts"
import { expect, resize, shorten, siteOf, slotOf, test, views, type Products } from "./workbench.ts"

const WORKBENCH = "11111111-1111-4111-8111-111111111111"
const TITLE = "Solo developers launching their first SaaS"
const [FIRST, SECOND] = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"]
const [CLAUDE] = AGENTS

async function openVideos(
  { computer, products, start }: { computer: Computer, products: Products, start: Parameters<typeof connectAgent>[0]["start"] }, agent: TestAgent = CLAUDE,
) {
  const { app, window } = await connectAgent({ computer, products, start }, agent, [])
  await openSite(products, app, window, "benevox")
  const site = siteOf(app, products.benevox)
  if (!site) throw new Error("Benevox has no view")
  const show = (entity: string) => computer.ask(agent.command, "show", { webUrl: products.benevox.addressOf(entity) })
  return { app, window, site, show }
}

for (const agent of AGENTS) {
  test(`#25 ${agent.name} changes a segment and an item, and each is shown in place without a click`, async ({ computer, products, start }) => {
    products.mentat.projects = [{ id: WORKBENCH, name: "Workbench", records: [] }]
    products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
    for (const entity of [FIRST, SECOND]) products.mentat.records.set(entity, { title: TITLE })
    // The list behind the dialog still holds the record's row, and another row has the same title.
    products.mentat.records.set(SECOND, { title: TITLE, draws: `
      <ul aria-hidden="true" style="position:absolute;top:300px"><li data-entity="${FIRST}">${TITLE}</li><li data-entity="${SECOND}">${TITLE}</li></ul>
      <table style="margin:90px 60px;border-spacing:0"><tr data-entity="${FIRST}"><td style="padding:12px">${TITLE}</td></tr><tr id="it" data-entity="${SECOND}"><td style="padding:12px">${TITLE}</td></tr></table>` })
    const { app, window } = await connectAgent({ computer, products, start }, agent, ["mentat", "fuseki"])
    const ask = (tool: string, request: object) => computer.ask(agent.command, tool, { request })
    const visible = async () => (await views(app)).find(({ visible }) => visible)?.url

    const answer = dataOf(await ask("mentat_update_entry", { projectId: WORKBENCH, entryId: SECOND, title: TITLE }))
    expect(answer).toMatchObject({ id: SECOND, webUrl: products.mentat.addressOf(SECOND) })
    await expect.poll(visible).toBe(products.mentat.addressOf(SECOND))
    // The entry's address holds only an id, so the card takes the code that Mentat answered.
    const { referenceCode } = answer as { referenceCode: string }
    await expect(changes(window)).toHaveText([`${referenceCode}${TITLE}Updated`])
    await expect(window.getByRole("button", { name: TITLE })).toHaveAttribute("title", `${referenceCode} · Updated title in Mentat / Workbench · Show this record in Mentat / Workbench`)
    const mentat = siteOf(app, products.mentat)
    if (!mentat) throw new Error("Mentat has no view")
    await expectLine(app, window, mentat, TITLE, "#it")
    await mentat.screenshot({ path: `artifacts/screens/focus-${agent.command}-mentat-site.png` })
    await window.screenshot({ path: `artifacts/screens/focus-${agent.command}-mentat.png` })

    await ask("fuseki_create_work_item", { projectKey: "KWB", title: "First launch setup" })
    await expect.poll(visible).toBe("https://fuseki.dev/dashboard/items/KWB-1")
    await expect(window.getByRole("button", { name: "Fuseki", exact: true })).toHaveAttribute("aria-pressed", "true")
    const fuseki = siteOf(app, products.fuseki)
    if (!fuseki) throw new Error("Fuseki has no view")
    await expectLine(app, window, fuseki, "First launch setup", "[data-entity='KWB-1']")
    // Each change was sent once, and showing it sent nothing.
    expect([products.mentat.changed, products.fuseki.changed]).toEqual([[TITLE], ["First launch setup"]])
    const writes = [...products.mentat.calls, ...products.fuseki.calls].filter(({ method, url, tool }) => method !== "GET" && tool === undefined && !/\/(auth|protocol|mcp)/.test(url))
    expect(writes).toEqual([])
  })
}

test("#25 a record that can't be shown stays saved, says why, and is one press away", async ({ computer, products, start }) => {
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
  products.fuseki.page = "<h1>Draft</h1><input id=draft><script>addEventListener('beforeunload', event => { if (draft.value !== 'saved') event.preventDefault() })</script>"
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["fuseki"])
  const site = siteOf(app, products.fuseki)
  if (!site) throw new Error("Fuseki has no view")
  // Chromium asks only about a page that somebody used.
  await app.evaluate(({ webContents }) => {
    const contents = webContents.getAllWebContents().find(candidate => candidate.getURL().startsWith("https://fuseki.dev"))
    contents?.sendInputEvent({ type: "mouseDown", x: 40, y: 80, button: "left", clickCount: 1 })
    contents?.sendInputEvent({ type: "mouseUp", x: 40, y: 80, button: "left", clickCount: 1 })
  })
  await computer.ask("claude", "fuseki_create_work_item", { request: { projectKey: "KWB", title: "KWB-5 test" } })
  await expect(changes(window)).toContainText("KWB-1KWB-5 testCreatedThe page on screen has unsaved changes")
  expect(site.url()).toBe("https://fuseki.dev/dashboard")
  await site.evaluate(() => { (document.getElementById("draft") as HTMLInputElement).value = "saved" })
  await window.getByRole("button", { name: "KWB-5 test" }).click()
  await expectLine(app, window, site, "KWB-5 test", "[data-entity='KWB-1']")
  expect(products.fuseki.changed).toEqual(["KWB-5 test"])
})

test("#25 a new change that can't be shown at once comes into view with its explanation", async ({ computer, products, start }) => {
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["fuseki"])
  await openSite(products, app, window, "benevox")
  const titles = ["One", "Two", "Three", "Four", "Five"]
  for (const [index, title] of titles.entries()) {
    const id = `00000000-0000-4000-8000-00000000000${index + 1}`
    products.benevox.records.set(id, { title })
    await computer.ask("claude", "show", { webUrl: products.benevox.addressOf(id) })
  }
  // The member may change this item and not look at it.
  products.fuseki.records.set("KWB-1", { title: "Hidden", gone: "forbidden" })
  const list = messages(window)
  const isInView = (text: string) => list.evaluate((element, wanted) => {
    const edge = element.getBoundingClientRect()
    const found = [...element.querySelectorAll("li:last-child *")].filter(part => part.childElementCount === 0 && part.textContent === wanted).flatMap(part => [...part.getClientRects()])
    return found.length > 0 && found.every(({ top, bottom }) => top >= edge.top - 1 && bottom <= edge.bottom + 1)
  }, text)
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await resize(app, window, width, height)
    // The member looks at an earlier result.
    await window.getByRole("button", { name: "Three", exact: true }).click()
    await expect.poll(() => path(window)).toMatch(/^M/)
    const title = `KWB-5 test at ${width}`
    await computer.ask("claude", "fuseki_update_work_item", { request: { referenceCode: "KWB-1", title } })
    await expect(changes(window).last()).toContainText(`KWB-1${title}UpdatedAccess denied`)
    await expect.poll(() => isInView("Access denied")).toBe(true)
    expect(await isInView(title)).toBe(true)
    await window.screenshot({ path: `artifacts/screens/focus-denied-${width}.png` })
  }
})

/** 4,000 rows of which only those in view exist, like the real backlog, and a filter that the address knows nothing about. */
const LONG_LIST = `<style>body{margin:0}</style><input id="search" value="no such video"><div id="list" style="height:500px;overflow:auto"><div id="all" style="position:relative"></div></div>
  <script>
    const draw = () => {
      const rows = Array.from({ length: 4000 }, (_, index) => index + 1).filter(() => !search.value)
      all.style.height = rows.length * 30 + "px"
      const first = Math.floor(list.scrollTop / 30)
      all.innerHTML = rows.slice(first, first + 20).map((row, index) => "<a style='position:absolute;left:40px;top:" + (first + index) * 30 + "px' data-entity='00000000-0000-4000-8000-" + String(row).padStart(12, "0") + "'>Same title</a>").join("")
    }
    search.oninput = list.onscroll = draw
    draw()
  </script>`

test("#26 the underlined result opens its record past filters and 4,000 rows, and the line follows the layout", async ({ computer, products, start }) => {
  const entity = "00000000-0000-4000-8000-000000003217"
  products.benevox.page = LONG_LIST
  products.benevox.records.set(entity, { title: "Same title" })
  const { app, window, site, show } = await openVideos({ computer, products, start })
  expect(dataOf(await show(entity))).toMatchObject({ product: "Benevox", address: products.benevox.addressOf(entity) })
  await expect(changes(window)).toHaveText(["BenevoxSame title"])
  await expectLine(app, window, site, "Same title", "main")

  // The member goes back to the list, where a filter hides it, and then to a page of the list without it.
  await site.evaluate(() => location.assign("/dashboard/studio/videos"))
  await expect(site.locator("#search")).toHaveValue("no such video")
  await expectNoLine(app, window)
  await site.locator("#search").fill("")
  await expect(site.locator(`[data-entity='${FIRST}']`)).toBeVisible()
  await expectNoLine(app, window)
  // It comes back for the very same record as soon as the list shows it.
  await site.locator("#list").evaluate(list => { list.scrollTop = 3210 * 30 })
  await expectLine(app, window, site, "Same title", `[data-entity='${entity}']`)
  await site.locator("#search").fill("again no such video")
  await expectNoLine(app, window)

  await window.getByRole("button", { name: "Same title" }).click()
  await expect.poll(() => site.url()).toBe(products.benevox.addressOf(entity))
  await expectLine(app, window, site, "Same title", "main")
  for (const [width, height] of [[1120, 700], [390, 844], [1586, 992]] as const) {
    await resize(app, window, width, height)
    await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
    await expectLine(app, window, site, "Same title", "main")
    await window.screenshot({ path: `artifacts/screens/focus-line-${width}.png` })
  }
  await window.getByRole("button", { name: "Console options" }).click()
  await window.getByRole("radio", { name: "Larger terminal text" }).click()
  await expectLine(app, window, site, "Same title", "main")
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(contents => contents.getURL().startsWith("https://benevox.dev"))?.setZoomFactor(1.25))
  await expect(async () => {
    const [middle, slot, d] = await Promise.all([
      site.locator("main").evaluate(element => (element.getBoundingClientRect().top + element.getBoundingClientRect().bottom) / 2), slotOf(window), path(window),
    ])
    expect(Math.abs(Number(/V([\d.]+)H[\d.]+$/.exec(d ?? "")?.[1]) - slot.y - middle * 1.25)).toBeLessThan(2)
  }).toPass()
})

for (const { scale, thickness } of [{ scale: 1.25, thickness: 1 }, { scale: 1.5, thickness: 2 }]) {
  test.describe(`at ${scale * 100}% display scale`, () => {
    test.use({ scale })
    test("#26 both halves of the line fill whole pixels of the screen in its full colour", async ({ computer, products, start }) => {
      products.benevox.records.set(FIRST, { title: "Scaled", draws: `<main data-entity="${FIRST}" style="position:absolute;left:200px;width:300px;height:180px">Scaled</main>` })
      const { app, window, site, show } = await openVideos({ computer, products, start })
      await show(FIRST)
      // Heights that fall on different parts of a pixel.
      for (const top of [101, 102, 103, 104, 105]) {
        await site.locator("main").evaluate((element, to) => { element.style.top = `${to}px` }, top)
        await expect(async () => {
          await expectLine(app, window, site, "Scaled", "main")
          const slot = await slotOf(window)
          const [, startX, startY, turn] = /^M([\d.]+) ([\d.]+)H([\d.]+)/.exec(await path(window) ?? "") ?? []
          const halves = [
            await acrossLine(app, "site", scale, [100, top + 90]),
            await acrossLine(app, "window", scale, [(Number(startX) + Math.min(Number(turn), slot.x - 1)) / 2, Number(startY)]),
          ]
          for (const half of halves) {
            const first = half.indexOf("line")
            expect(half.filter(colour => colour === "line"), half.join(" ")).toHaveLength(thickness)
            // The pixels right beside it look like those farther away.
            const red = half.map(colour => Number(colour.split(",")[0]))
            expect(Math.abs((red[first - 1] ?? 0) - (red[0] ?? 255)), half.join(" ")).toBeLessThan(8)
            expect(Math.abs((red[first + thickness] ?? 0) - (red.at(-1) ?? 255)), half.join(" ")).toBeLessThan(8)
          }
        }).toPass()
      }
      await window.screenshot({ path: `artifacts/screens/focus-line-scale-${scale * 100}.png` })
    })
  })
}

test("#26 the shown result stays in the list through every layout, until the member scrolls it away", async ({ computer, products, start }) => {
  // Enough of them that the messages scroll.
  const titles = ["One", "Two", "Three", "Four", "Five", "Seven", "Eight", "Nine", "Ten", "Eleven", "Six"]
  for (const [index, title] of titles.entries()) products.benevox.records.set(`00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, { title: `${title} of several records with a title that wraps` })
  const { app, window, site, show } = await openVideos({ computer, products, start })
  for (const { id } of products.benevox.records.all) await show(id)
  const title = "Six of several records with a title that wraps"
  const follows = () => expectLine(app, window, site, title, "main")
  const textSize = async (name: string) => {
    await window.getByRole("button", { name: "Console options" }).click()
    await window.getByRole("radio", { name }).click()
  }
  const layouts = async (check: () => Promise<void>) => {
    for (const size of ["Largest terminal text", "Smallest terminal text", "Standard terminal text"]) {
      await textSize(size)
      await check()
      for (const [width, height] of [[1280, 720], [1586, 992], [390, 844], [1440, 900]] as const) {
        await resize(app, window, width, height)
        await check()
      }
    }
  }
  await follows()
  await layouts(follows)
  await window.getByRole("button", { name: "Full screen" }).click()
  await follows()
  await window.keyboard.press("Escape")
  await follows()

  // What the member scrolled away stays away.
  await messages(window).evaluate(list => { list.scrollTop = 0 })
  await expectNoLine(app, window)
  await layouts(() => expectNoLine(app, window))
})

test("#26 a result whose state changes leaves the list where the member scrolled it", async ({ computer, products, start }) => {
  const ids = Array.from({ length: 8 }, (_, index) => `00000000-0000-4000-8000-00000000000${index + 1}`)
  for (const [index, entity] of ids.entries()) products.benevox.records.set(entity, { title: `Record ${index + 1}`, ...(index === 7 && { draws: "<h1>Bare</h1>" }) })
  const { app, window, site, show } = await openVideos({ computer, products, start })
  for (const entity of ids.slice(0, 7)) await show(entity)
  const list = messages(window)
  const last = changes(window).last()
  const isInView = () => last.getByRole("button").evaluate(button => {
    const [edge, box] = [button.closest("ol")?.getBoundingClientRect(), button.getBoundingClientRect()]
    return edge !== undefined && box.top >= edge.top - 1 && box.bottom <= edge.bottom + 1
  })

  const bare = show(ids[7] ?? "")
  await expect(last).toContainText("Opening…")
  await expect.poll(isInView).toBe(true)
  await list.evaluate(element => { element.scrollTop = 0 })
  expect(textOf(await bare)).toBe("The record is open, but it can’t be marked on this page.")
  await expect(last).toContainText("can’t be marked")
  // Whatever the new state moves has moved once the window drew it.
  await list.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  expect(await list.evaluate(element => element.scrollTop)).toBe(0)

  // The same record is asked for again, so its result comes back into view.
  await list.evaluate(element => { element.scrollTop = 0 })
  products.benevox.records.set(ids[7] ?? "", { title: "Record 8", draws: undefined })
  await show(ids[7] ?? "")
  await expectLine(app, window, site, "Record 8", "main")
  expect(await isInView()).toBe(true)
})

test("#27 a page that takes the place of a record is never called the record's", async ({ computer, products, start }) => {
  for (const [index, entity] of [FIRST, SECOND].entries()) products.benevox.records.set(entity, { title: `Record ${index + 1}` })
  const { app, window, site, show } = await openVideos({ computer, products, start })
  const list = "https://benevox.dev/dashboard/studio/videos"
  await show(FIRST)
  const first = changes(window).filter({ hasText: "Record 1" })
  const own = `${FIRST}$`
  // The member chooses a result, and its page opens while the product is still asked for it.
  await show(SECOND)
  let held = products.server.hold(new RegExp(`gateway.*${own}`))
  await window.getByRole("button", { name: "Record 1" }).click()
  await expect.poll(() => products.server.pending).toHaveLength(1)
  await expectLine(app, window, site, "Record 1", "main")
  held()
  await expect(first).toHaveText("BenevoxRecord 1")

  // The agent leaves while the record's page is still on its way.
  await show(SECOND)
  held = products.server.hold(new RegExp(`^https://benevox.*${own}`))
  await window.getByRole("button", { name: "Record 1" }).click()
  await expect.poll(() => products.server.pending).toHaveLength(1)
  await computer.ask("claude", "navigate", { webUrl: list })
  held()
  await expect(first).toHaveText("BenevoxRecord 1Another page was opened in its place.")
  expect(site.url()).toBe(list)
  await expectNoLine(app, window)

  // The agent leaves once the record was seen, which says nothing against it.
  await window.getByRole("button", { name: "Record 1" }).click()
  await expectLine(app, window, site, "Record 1", "main")
  await computer.ask("claude", "navigate", { webUrl: list })
  await expectNoLine(app, window)
  await expect(first).toHaveText("BenevoxRecord 1")

  // The page is slow to draw its record, and the member goes on to another one without waiting for it.
  products.benevox.records.set(SECOND, { title: "Record 2", draws: "<h1>Still loading</h1>" })
  const slow = show(SECOND)
  await expect(changes(window).last()).toContainText("Opening…")
  await expect(site.getByRole("heading")).toHaveText("Still loading")
  await site.evaluate(() => history.pushState({}, "", "/dashboard/studio/videos"))
  expect(textOf(await slow)).toBe("Another page was opened in its place.")
  await expect(changes(window).filter({ hasText: "Record 2" })).toHaveText("BenevoxRecord 2Another page was opened in its place.")
})

test("#26 the outline leaves what the site shows over the record alone", async ({ computer, products, start }) => {
  const over = (id: string, place: string) => `<div id="${id}" style="position:fixed;${place};background:#fff;overflow:hidden"><button style="margin:20px">Accept all</button></div>`
  products.benevox.records.set(FIRST, { title: "First", draws: `<style>body{margin:0}main{position:absolute;left:100px;top:40px;width:300px;height:400px}</style>
    <main data-entity="${FIRST}"><h1>First</h1></main>${over("notice", "left:20px;top:320px;width:200px;height:80px")}${over("menu", "left:300px;top:20px;width:60px;height:60px")}` })
  const { app, window, site, show } = await openVideos({ computer, products, start })
  await show(FIRST)
  await expectLine(app, window, site, "First", "main")
  // The left edge runs at 100, the upper one at 40, the right one at 399 and the lower one at 439.
  const drawn = () => areDrawn(app, [[100, 310], [100, 330], [100, 360], [100, 390], [100, 410], [280, 40], [310, 40], [350, 40], [370, 40], [399, 200], [200, 439]])
  await expect.poll(drawn).toEqual([true, false, false, false, true, true, false, false, true, true, true])
  await site.screenshot({ path: "artifacts/screens/focus-covered.png" })
  await site.locator("#notice").evaluate(notice => notice.remove())
  await expect.poll(drawn).toEqual([true, true, true, true, true, true, false, false, true, true, true])

  // Something lies over the middle of the record's edge, and the line ends where the edge can still be seen.
  await site.locator("#menu").evaluate(menu => { menu.style.cssText = "position:fixed;left:50px;top:200px;width:200px;height:100px;background:#fff" })
  await expect(async () => {
    const end = Number(/V([\d.]+)H[\d.]+$/.exec(await path(window) ?? "")?.[1]) - (await slotOf(window)).y
    expect(Math.abs(end - 120)).toBeLessThan(1)
  }).toPass()
  await expect.poll(() => areDrawn(app, [[50, 120], [100, 120], [100, 250], [100, 350]])).toEqual([true, true, false, true])
})

test("#27 the line goes with either end and comes back only for the same record", async ({ computer, products, start }) => {
  const far = `<style>body{margin:0}main{margin:40px 60px;padding:20px}</style><main data-entity="${FIRST}"><h1>First</h1></main><p style="margin-top:2000px">End</p>`
  products.benevox.records.set(FIRST, { title: "First", draws: far })
  // Enough of them that the messages scroll.
  const others = ["Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth", "Tenth", "Eleventh"]
  for (const [index, title] of others.entries()) products.benevox.records.set(`00000000-0000-4000-8000-${String(index + 2).padStart(12, "0")}`, { title })
  const { app, window, site, show } = await openVideos({ computer, products, start })
  products.fuseki.member = "member"
  for (const { id } of [...products.benevox.records.all].reverse()) await show(id)
  await expect(changes(window)).toHaveCount(others.length + 1)
  await expectLine(app, window, site, "First", "main")

  await site.evaluate(() => scrollTo(0, 1500))
  await expectNoLine(app, window)
  await site.evaluate(() => scrollTo(0, 0))
  await expectLine(app, window, site, "First", "main")

  const list = messages(window)
  await list.evaluate(element => { element.scrollTop = 0 })
  await expectNoLine(app, window)
  await list.evaluate(element => { element.scrollTop = element.scrollHeight })
  await expectLine(app, window, site, "First", "main")

  // The site shows another record without loading a page, like the real ones do.
  const swap = (from: string, to: string) => site.evaluate(([one, other]) => {
    history.pushState({}, "", `/dashboard/studio/videos/${other}`)
    document.querySelector(`[data-entity="${one}"]`)?.setAttribute("data-entity", other)
  }, [from, to] as const)
  await swap(FIRST, SECOND)
  await expectNoLine(app, window)
  await swap(SECOND, FIRST)
  await expectLine(app, window, site, "First", "main")

  // Something of the site covers the record, or the same id appears twice.
  await site.evaluate(() => document.body.insertAdjacentHTML("beforeend", "<div id=cover role=listbox style='position:fixed;inset:0;background:#fff'>Filter</div>"))
  await expectNoLine(app, window)
  await site.evaluate(() => document.getElementById("cover")?.remove())
  await expectLine(app, window, site, "First", "main")

  await openSite(products, app, window, "fuseki")
  await expect.poll(() => path(window)).toBeNull()
  await window.getByRole("button", { name: "Benevox", exact: true }).click()
  await expectLine(app, window, site, "First", "main")
  await window.getByRole("button", { name: "Settings" }).click()
  await expect(window.locator(".thread")).toHaveCount(0)
  await window.getByRole("button", { name: "Workspace", exact: true }).click()
  await expectLine(app, window, site, "First", "main")
  await window.getByRole("button", { name: "Reload website" }).click()
  await expectLine(app, window, site, "First", "main")
})

test("#28 a missing, ambiguous, denied, unmarked or untrusted target marks nothing and says why", async ({ computer, products, start }) => {
  const id = (number: number) => `00000000-0000-4000-8000-00000000000${number}`
  products.benevox.records.set(id(2), { title: "Twice", draws: `<p data-entity="${id(2)}">Twice</p><p data-entity="${id(2)}">Twice</p>` })
  products.benevox.records.set(id(3), { title: "Secret", gone: "forbidden" })
  products.benevox.records.set(id(4), { title: "Bare", draws: `<h1>Bare</h1><a href="/dashboard/studio/videos/${id(4)}">Bare</a>` })
  const { app, window, site, show } = await openVideos({ computer, products, start })
  const last = changes(window).last()

  expect(textOf(await show(id(1)))).toBe("This draft is missing.")
  await expect(last).toHaveText(`Benevox${id(1)}This draft is missing.`)
  // The site shows its own empty state.
  await expect(site.getByRole("heading")).toHaveText("There is no such record")
  await expectNoLine(app, window)
  await window.screenshot({ path: "artifacts/screens/focus-missing.png" })

  expect(textOf(await show(id(2)))).toBe("No unique match")
  await expect(last).toHaveText("BenevoxTwiceNo unique match")
  await expectNoLine(app, window)
  // The other copy goes away, and the one that is left is the record.
  await site.evaluate(() => document.querySelector("[data-entity]")?.remove())
  await expect(last).toHaveText("BenevoxTwice")
  await expectLine(app, window, site, "Twice", "[data-entity]")

  // The record's page opens while the product is asked, and the site explains it there.
  expect(textOf(await show(id(3)))).toBe("Access denied")
  await expect(last).toHaveText(`Benevox${id(3)}Access denied`)
  await expect(site.getByRole("heading")).toHaveText("There is no such record")
  await expectNoLine(app, window)

  const restore = await shorten(app, MARK_WAIT_MS)
  const bare = textOf(await show(id(4)))
  await restore()
  expect(bare).toBe("The record is open, but it can’t be marked on this page.")
  await expect(last).toContainText(bare)
  await expectNoLine(app, window)

  const count = await changes(window).count()
  for (const webUrl of ["https://benevox.dev.elsewhere.test/dashboard/studio/videos/" + id(2), "https://benevox.dev/api/auth/session", "https://benevox.dev/dashboard"]) {
    expect(textOf(await computer.ask("claude", "show", { webUrl }))).toContain("Untrusted address")
  }
  expect(await changes(window).count()).toBe(count)
  expect(textOf(await computer.ask("claude", "show", { webUrl: "https://mentat.business/dashboard/business-intelligence/entries/" + id(1) }))).toBe("Sign in to Mentat to see this record.")

  // The site takes the project out of its addresses, and looks for an entry in the project that the member chose last.
  products.mentat.projects = [{ id: WORKBENCH, name: "Workbench", records: [] }]
  products.mentat.records.set(id(5), { title: "Copied" })
  await openSite(products, app, window, "mentat")
  const copied = (entity: string) => computer.ask("claude", "show", { webUrl: `https://mentat.business/dashboard/business-intelligence/entries/${entity}` })
  expect(textOf(await copied(id(6)))).toBe("This entry is missing.")
  await expect(last).toHaveText(`Mentat${id(6)}This entry is missing.`)
  expect(dataOf(await copied(id(5)))).toMatchObject({ product: "Mentat" })
  await expect(last).toHaveText("MentatCopied")
})

test("#26 #28 an entry is found again under every address it has, whatever project was opened since", async ({ computer, products, start }) => {
  const [one, two] = [WORKBENCH, "22222222-2222-4222-8222-222222222222"]
  products.mentat.projects = [{ id: one, name: "One", records: [] }, { id: two, name: "Two", records: [] }]
  products.mentat.records.set(FIRST, { title: "In one", project: one })
  products.mentat.records.set(SECOND, { title: "In two", project: two })
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, [])
  await openSite(products, app, window, "mentat")
  const site = siteOf(app, products.mentat)
  if (!site) throw new Error("Mentat has no view")
  const copied = (entity: string) => `https://mentat.business/dashboard/business-intelligence/entries/${entity}`
  const within = (entity: string, project: string) => `${copied(entity)}?project=${project}`
  const show = async (webUrl: string) => textOf(await computer.ask("claude", "show", { webUrl }))

  // The site looks in the project that was opened last, which is the first one.
  expect(await show(copied(SECOND))).toBe("This entry is missing.")
  await show(copied(FIRST))
  await expectLine(app, window, site, "In one", "main")
  await show(within(SECOND, two))
  await expect(changes(window)).toHaveText(["MentatIn two", "MentatIn one"])
  await expectLine(app, window, site, "In two", "main")

  // The site remembers the second project now, and the first entry is still found.
  for (const address of [within(FIRST, one), copied(FIRST), within(FIRST, two)]) {
    await show(within(SECOND, two))
    await show(address)
    await expectLine(app, window, site, "In one", "main")
  }
  await show(within(SECOND, two))
  await window.getByRole("button", { name: "In one" }).click()
  await expectLine(app, window, site, "In one", "main")
  await expect(changes(window)).toHaveText(["MentatIn two", "MentatIn one"])
})
