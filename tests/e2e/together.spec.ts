import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { AGENTS, connectAgent, dataOf } from "./agent-session.ts"
import { changes, expectLine, path } from "./line.ts"
import { expectWholeQuestion } from "./question.ts"
import { expect, hasKeyring, leave, resize, siteOf, test } from "./workbench.ts"

test.skip(!hasKeyring, "An agent gets no access without a keyring")

const PROJECT = "11111111-1111-4111-8111-111111111111"
const [SEGMENT, OLD] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"]
const [CLAUDE] = AGENTS
const TITLE = "Solo developers launching their first SaaS"
/** The least of the terminal that is still of use: a prompt with its frame, and a line above it. */
const ROWS = 4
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
    const lines = [...document.querySelectorAll(".receipts button span")].at(-1)?.getClientRects() ?? []
    const isInView = ({ top, bottom }: DOMRect) => top >= receipts.top - 1 && bottom <= receipts.bottom + 1
    const [receipts, approval] = [box(".receipts"), box(".approval")]
    return {
      below: approval.top >= receipts.bottom, above: receipts.bottom >= receipts.top,
      scrolls: area !== null && (area.scrollHeight > area.clientHeight || area.scrollWidth > area.clientWidth),
      result: [...lines].every(isInView), end: [...lines].slice(-1).some(isInView),
    }
  })
  /** Whole rows of the terminal on screen. */
  const rows = () => window.getByRole("region", { name: "Claude Code terminal" }).evaluate(pane => {
    const { top, bottom } = pane.getBoundingClientRect()
    return [...pane.querySelectorAll(".xterm-rows > div")].map(row => row.getBoundingClientRect()).filter(row => row.height > 0 && row.top >= top - 1 && row.bottom <= bottom + 1).length
  })
  for (const size of ["standard", "larger"]) {
    if (size === "larger") {
      await window.getByRole("button", { name: "Console options" }).click()
      await window.getByRole("button", { name: "Larger terminal text" }).click()
    }
    for (const [width, height] of SIZES) {
      await resize(app, window, width, height)
      await test.step(`${size} text at ${width}`, async () => {
        await window.screenshot({ path: `artifacts/screens/together-${size}-${width}.png` })
        // The narrowest window has no room for a whole title of many lines. The line starts at its last one.
        await expect.poll(boxes).toEqual({ below: true, above: true, scrolls: false, result: size === "standard" || width > 390, end: true })
        await expect.poll(rows).toBeGreaterThanOrEqual(ROWS)
        await expectWholeQuestion(panel, ["Mentat", "CS-02", "Revision 12", "agent@example.test", "This can’t be undone.", "experiments left testing nothing."])
        await expectLine(app, window, site, TITLE, "main")
        await window.screenshot({ path: `artifacts/screens/together-${size}-${width}.png` })
        await site.screenshot({ path: `artifacts/screens/together-${size}-${width}-site.png` })
      })
    }
    // Nothing else has room beside the question in the lowest windows, and everything comes back with the room.
    for (const [width, height] of [[1000, 560], [390, 480]] as const) {
      await resize(app, window, width, height)
      await expect.poll(async () => (await boxes()).scrolls).toBe(false)
      for (const name of ["Cancel", "Delete"]) await expect(panel.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 })
      await window.screenshot({ path: `artifacts/screens/together-lowest-${size}-${width}.png` })
    }
  }
  await resize(app, window, 1440, 900)
  await expect.poll(rows).toBeGreaterThanOrEqual(ROWS)
  await expectLine(app, window, site, TITLE, "main")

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

test("#13 #27 #31 showing changes, asking the site about a record and deleting one leave no token readable on the computer", async ({ computer, products, start }) => {
  const { mentat } = products
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  mentat.records.set(OLD, { title: "Old", revision: 12 })
  mentat.records.set(SEGMENT, { title: "Solo developers" })
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["mentat"])
  const site = siteOf(app, mentat)
  if (!site) throw new Error("Mentat has no view")
  await computer.ask(CLAUDE.command, "mentat_update_entry", { request: { projectId: PROJECT, entryId: SEGMENT, title: "Solo" } })
  await expectLine(app, window, site, "Solo", "main")
  await window.getByRole("button", { name: "Solo", exact: true }).click()
  await expectLine(app, window, site, "Solo", "main")
  const panel = window.locator(".approval")
  // Without an answer the note of the delete stays as well.
  mentat.lost = "delete_entry"
  mentat.brokenTool = "get_history"
  void computer.ask(CLAUDE.command, "mentat_delete_entry", { request: { projectId: PROJECT, entryId: OLD, canvasVersion: 12 } }).catch(() => undefined)
  await panel.getByRole("button", { name: "Delete", exact: true }).click()
  await expect(panel.getByRole("heading")).toHaveText("Outcome unknown")
  await leave(app)

  const entries = await readdir(computer.data, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(({ parentPath, name }) => join(parentPath, name))
  expect(files.some(file => file.includes("claude-code.default.mentat"))).toBe(true)
  expect(files.some(file => file.endsWith("sent-deletes.json"))).toBe(true)
  const readable: string[] = []
  // The tokens of the agent's access, of its renewal and of the member's site, as the fake product writes them.
  for (const file of files) if (/refresh-\d|\.signature|\.site-token/.test(await readFile(file, "latin1"))) readable.push(file)
  expect(readable).toEqual([])
})
