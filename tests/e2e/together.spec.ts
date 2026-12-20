import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import type { Page } from "@playwright/test"

import { AGENTS, connectAgent, dataOf } from "./agent-session.ts"
import { answerRestart, send, tell } from "./host-messages.ts"
import { changes, expectLine, path } from "./line.ts"
import { expectWholeQuestion } from "./question.ts"
import { expect, expectToFit, hasKeyring, leave, resize, siteOf, slotOf, test, views } from "./workbench.ts"

test.skip(!hasKeyring, "An agent gets no access without a keyring")

const PROJECT = "11111111-1111-4111-8111-111111111111"
const [SEGMENT, OLD] = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"]
const [CLAUDE] = AGENTS
const TITLE = "Solo developers launching their first SaaS"
/** The least of the terminal that is still of use: a prompt with its frame, and a line above it. */
const ROWS = 4
const SIZES = [[1440, 900], [1586, 992], [1280, 720], [1366, 728], [1920, 1080], [390, 844]] as const

/** How the list of changes and the question share the console. */
const boxesOf = (window: Page) => window.evaluate(() => {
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
const rowsOf = (window: Page) => window.getByRole("region", { name: "Claude Code terminal" }).evaluate(pane => {
  const { top, bottom } = pane.getBoundingClientRect()
  return [...pane.querySelectorAll(".xterm-rows > div")].map(row => row.getBoundingClientRect()).filter(row => row.height > 0 && row.top >= top - 1 && row.bottom <= bottom + 1).length
})

// Letters and their lines fall on whole pixels of the screen, so each scale needs other room.
for (const scale of [1, 1.5]) {
  test.describe(`at ${scale * 100}% display scale`, () => {
    test.use({ scale })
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
      const boxes = () => boxesOf(window)
      const rows = () => rowsOf(window)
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
        // In the lowest windows the terminal and then the question give way, so that the last result can still be read and
        // pressed. Everything comes back with the room.
        for (const [width, height] of [[1000, 560], [1000, 500], [700, 480], [390, 480]] as const) {
          await resize(app, window, width, height)
          await expect.poll(boxes).toMatchObject({ below: true, above: true, scrolls: false, end: true })
          await expect.poll(rows).toBeGreaterThanOrEqual(1)
          expect(await list.getByRole("button", { name: TITLE }).evaluate(button => {
            const { left, top, width, height } = [...button.querySelector("span")?.getClientRects() ?? []].at(-1) ?? new DOMRect()
            return button.contains(document.elementFromPoint(left + width / 2, top + height / 2))
          })).toBe(true)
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
  })
}

test("#19 #25 #31 #37 an update, a waiting delete, a stopped change, the list of changes and the agent picker share the window at every size", async ({ computer, products, start }) => {
  const { mentat } = products
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  mentat.records.set(OLD, { title: "KWB-5 test Agencies that resell to their own customers", code: "CS-02", revision: 12 })
  mentat.records.set(SEGMENT, { title: "Solo developers" })
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["mentat"])
  const site = siteOf(app, mentat)
  if (!site) throw new Error("Mentat has no view")
  const ask = (tool: string, request: object) => computer.ask(CLAUDE.command, tool, { request })
  await ask("mentat_update_entry", { projectId: PROJECT, entryId: SEGMENT, title: TITLE })
  await expectLine(app, window, site, TITLE, "main")
  const panel = window.locator(".approval")
  await tell(app, { status: "ready", version: "0.2.0" })
  await send(app, { type: "sites", open: [{ product: "mentat", access: "member", load: "ready", held: true }], active: "mentat" })
  const stopped = window.locator(".right .notice")
  await expect(stopped).toContainText("Workbench stopped a change on this page")
  await answerRestart(app, [
    { kind: "session", id: PROJECT, agent: "claude-code" }, { kind: "changes", count: 1 }, { kind: "question", id: PROJECT, code: "CS-02" },
  ])
  const update = window.locator(".update").getByRole("button", { name: "Restart" })
  const restart = window.locator(".restart")
  const picker = window.getByRole("button", { name: "Choose agent" })

  for (const size of ["standard", "larger"]) {
    if (size === "larger") {
      await window.getByRole("button", { name: "Console options" }).click()
      await window.getByRole("button", { name: "Larger terminal text" }).click()
    }
    for (const [width, height] of SIZES) {
      await resize(app, window, width, height)
      const shot = (name: string) => window.screenshot({ path: `artifacts/screens/window-${name}-${size}-${width}.png` })
      /** The question loses nothing, and no message covers the website or another one. */
      const expectRoom = async (whole = true) => {
        await expectToFit(window)
        if (whole) await expectWholeQuestion(panel, ["Mentat", "CS-02", "Revision 12", "agent@example.test", "This can’t be undone.", "experiments left testing nothing."])
        await expect.poll(async () => (await boxesOf(window)).scrolls).toBe(false)
        for (const button of [update, picker, stopped.getByRole("button", { name: "Close" })]) await expect(button).toBeInViewport({ ratio: 1 })
        await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
      }
      await test.step(`${size} text at ${width}`, async () => {
        // A question for each size, because the agent gives its request up after a minute.
        const waiting = ask("mentat_delete_entry", { projectId: PROJECT, entryId: OLD, canvasVersion: 12 })
        await expect(panel).toBeVisible()
        await expectRoom()
        await expect.poll(() => boxesOf(window)).toMatchObject({ below: true, above: true, end: true })
        await expect.poll(() => rowsOf(window)).toBeGreaterThanOrEqual(ROWS)
        await expectLine(app, window, site, TITLE, "main")
        await shot("all")

        // Every choice of the menu is in front of whatever lies below it.
        await picker.click()
        for (const name of ["Claude Code", "Codex"]) {
          const choice = window.locator(".popup").getByRole("button", { name, exact: true })
          await expect(choice).toBeInViewport({ ratio: 1 })
          expect(await choice.evaluate(element => {
            const { left, top, width, height, right } = element.getBoundingClientRect()
            return element.contains(document.elementFromPoint(left + width / 2, top + height / 2)) && right <= (document.querySelector(".left")?.getBoundingClientRect().right ?? 0)
          })).toBe(true)
        }
        await shot("picker")
        await window.keyboard.press("Escape")

        await update.click()
        await expect(restart).toContainText("Restarting ends the Claude Code session and whatever it is doing. The console’s list of one change goes away. The change stays saved. The question about deleting CS-02 goes away, and nothing is deleted.")
        await shot("restart")
        // In the narrowest window with larger text the question scrolls while this message is open, and keeps its choices in view.
        await expectRoom(size === "standard" || width > 390)
        for (const name of ["Cancel", "Delete"]) await expect(panel.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 })
        for (const name of ["Restart now", "Not now"]) await expect(restart.getByRole("button", { name })).toBeInViewport({ ratio: 1 })
        await restart.getByRole("button", { name: "Not now" }).click()
        await expect(restart).toHaveCount(0)
        await panel.getByRole("button", { name: "Cancel" }).click()
        expect((await waiting).isError).toBe(true)
        await panel.getByRole("button", { name: "Close" }).click()
        await expect(panel).toHaveCount(0)
      })
    }
  }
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
