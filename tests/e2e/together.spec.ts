import { AGENTS, connectAgent, dataOf } from "./agent-session.ts"
import { changes, expectLine, path } from "./line.ts"
import { expectWholeQuestion } from "./question.ts"
import { expect, siteOf, test } from "./workbench.ts"

test.skip(process.platform === "linux", "The container has no keyring, so an agent has no access to change or delete with.")
// Each size reads the pixels of the page several times.
test.setTimeout(240_000)

const PROJECT = "11111111-1111-4111-8111-111111111111"
const [SEGMENT, OLD] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"]
const [CLAUDE] = AGENTS
const TITLE = "Solo developers launching their first SaaS"
const SIZES = [[1440, 900], [1586, 992], [1280, 720], [1920, 1080], [390, 844]] as const

test("#25 #31 a list of changes and a question fit together at every size, and the question loses nothing", async ({ computer, products, start }) => {
  const { mentat } = products
  mentat.projects = [{ id: PROJECT, name: "Workbench with a project name that is far longer than the console", records: [] }]
  mentat.records.set(OLD, { title: `KWB-5 test ${"a very long title that has to wrap ".repeat(14)}`, code: "CS-02", revision: 12 })
  mentat.records.set(SEGMENT, { title: "Solo developers" })
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["mentat"])
  const site = siteOf(app, mentat)
  if (!site) throw new Error("Mentat has no view")
  const ask = (tool: string, request: object) => computer.ask(CLAUDE.command, tool, { request })
  for (const title of ["First draft", "Second draft", "Third draft", TITLE]) await ask("mentat_update_entry", { projectId: PROJECT, entryId: SEGMENT, title })
  await expect(changes(window)).toHaveCount(4)
  await expectLine(app, window, site, TITLE, "main")

  const panel = window.locator(".approval")
  const list = window.getByRole("list", { name: "Changes" })
  const waiting = ask("mentat_delete_entry", { projectId: PROJECT, entryId: OLD, canvasVersion: 12 })
  await expect(panel).toBeVisible()
  // The list moved up to make room, and the line goes with it.
  await expectLine(app, window, site, TITLE, "main")
  const boxes = () => window.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect() ?? new DOMRect()
    const area = document.querySelector(".console")
    const title = [...document.querySelectorAll(".receipts button span")].at(-1)?.getBoundingClientRect() ?? new DOMRect()
    const [receipts, approval] = [box(".receipts"), box(".approval")]
    return {
      below: approval.top >= receipts.bottom, above: receipts.bottom >= receipts.top,
      scrolls: area !== null && (area.scrollHeight > area.clientHeight || area.scrollWidth > area.clientWidth),
      result: title.top >= receipts.top - 1 && title.bottom <= receipts.bottom + 1,
    }
  })
  for (const size of ["standard", "larger"]) {
    if (size === "larger") {
      await window.getByRole("button", { name: "Console options" }).click()
      await window.getByRole("button", { name: "Larger terminal text" }).click()
    }
    for (const [width, height] of SIZES) {
      await app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0]?.setContentSize(to[0], to[1]), [width, height] as const)
      await expect.poll(() => window.evaluate(() => innerWidth)).toBeLessThanOrEqual(width)
      await test.step(`${size} text at ${width}`, async () => {
        await window.screenshot({ path: `artifacts/screens/together-${size}-${width}.png` })
        await expect.poll(boxes).toEqual({ below: true, above: true, scrolls: false, result: true })
        await expectWholeQuestion(panel, ["Mentat", "CS-02", "Revision 12", "agent@example.test", "This can’t be undone.", "experiments left testing nothing."])
        await expectLine(app, window, site, TITLE, "main")
        await window.screenshot({ path: `artifacts/screens/together-${size}-${width}.png` })
        await site.screenshot({ path: `artifacts/screens/together-${size}-${width}-site.png` })
      })
    }
  }

  // Another change is saved while the member still reads the question, which stays where it is.
  const before = await panel.boundingBox()
  await ask("mentat_add_entry", { projectId: PROJECT, title: "Agencies" })
  await expectLine(app, window, site, "Agencies", "main")
  expect(await panel.boundingBox()).toEqual(before)
  await expectWholeQuestion(panel, ["CS-02", "This can’t be undone."])
  await expect(panel.getByRole("button", { name: "Delete", exact: true })).toBeEnabled()
  await panel.getByRole("button", { name: "Delete", exact: true }).click()
  expect(dataOf(await waiting)).toMatchObject({ outcome: "answered", answer: { state: "deleted" } })
  await panel.getByRole("button", { name: "Close" }).click()
  await expect(panel).toHaveCount(0)
  await expect(list.getByRole("listitem")).toHaveCount(5)
  await expect.poll(() => path(window)).toMatch(/^M/)
  await expectLine(app, window, site, "Agencies", "main")
})

test("#27 #31 the line follows a result that a question moves without changing its size", async ({ computer, products, start }) => {
  const { mentat } = products
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  mentat.records.set(OLD, { title: "Old", revision: 12 })
  mentat.records.set(SEGMENT, { title: "Solo developers" })
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["mentat"])
  const site = siteOf(app, mentat)
  if (!site) throw new Error("Mentat has no view")
  const ask = (tool: string, request: object) => computer.ask(CLAUDE.command, tool, { request })
  await ask("mentat_update_entry", { projectId: PROJECT, entryId: SEGMENT, title: "Solo" })
  await expectLine(app, window, site, "Solo", "main")
  const list = window.getByRole("list", { name: "Changes" })
  const place = async () => await list.boundingBox() ?? { y: 0, height: 0 }
  const before = await place()

  const panel = window.locator(".approval")
  const waiting = ask("mentat_delete_entry", { projectId: PROJECT, entryId: OLD, canvasVersion: 12 })
  await expect(panel).toBeVisible()
  const beside = await place()
  expect(beside.height).toBeCloseTo(before.height, 0)
  expect(beside.y).toBeLessThan(before.y - 50)
  await expectLine(app, window, site, "Solo", "main")
  await panel.getByRole("button", { name: "Cancel" }).click()
  await waiting
  await expectLine(app, window, site, "Solo", "main")
  await panel.getByRole("button", { name: "Close" }).click()
  await expect.poll(async () => (await place()).y).toBeCloseTo(before.y, 0)
  await expectLine(app, window, site, "Solo", "main")
})
