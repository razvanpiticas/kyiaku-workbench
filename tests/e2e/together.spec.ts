import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import type { Page } from "@playwright/test"

import { AGENTS, connectAgent } from "./agent-session.ts"
import { answerRestart, send, tell } from "./host-messages.ts"
import { changes, expectLine } from "./line.ts"
import { expect, expectToFit, hasKeyring, leave, resize, siteOf, slotOf, test, views } from "./workbench.ts"

test.skip(!hasKeyring, "An agent gets no access without a keyring")

const PROJECT = "11111111-1111-4111-8111-111111111111"
const SEGMENT = "22222222-2222-4222-8222-222222222222"
const [CLAUDE] = AGENTS
const TITLE = "Solo developers launching their first SaaS"
/** The least of the terminal that is still of use: a prompt with its frame, and a line above it. */
const ROWS = 4
const SIZES = [[1440, 900], [1586, 992], [1280, 720], [1366, 728], [1920, 1080], [390, 844]] as const

/** How the list of changes lies in the console. */
const listOf = (window: Page) => window.evaluate(() => {
  const area = document.querySelector(".console")
  const list = document.querySelector(".receipts")?.getBoundingClientRect() ?? new DOMRect()
  const lines = [...document.querySelectorAll(".receipts button span")].at(-1)?.getClientRects() ?? []
  return {
    scrolls: area !== null && (area.scrollHeight > area.clientHeight || area.scrollWidth > area.clientWidth),
    result: lines.length > 0 && [...lines].every(({ top, bottom }) => top >= list.top - 1 && bottom <= list.bottom + 1),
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
    test("#25 the list of changes leaves the terminal room at every size", async ({ computer, products, start }) => {
      const { mentat } = products
      mentat.projects = [{ id: PROJECT, name: "Workbench with a project name that is far longer than the console", records: [] }]
      mentat.records.set(SEGMENT, { title: "Solo developers" })
      const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["mentat"])
      const site = siteOf(app, mentat)
      if (!site) throw new Error("Mentat has no view")
      const ask = (tool: string, request: object) => computer.ask(CLAUDE.command, tool, { request })
      for (const title of ["First draft", "Second draft", "Third draft", TITLE]) await ask("mentat_update_entry", { projectId: PROJECT, entryId: SEGMENT, title })
      await expect(changes(window)).toHaveCount(4)
      for (const size of ["standard", "larger"]) {
        if (size === "larger") {
          await window.getByRole("button", { name: "Console options" }).click()
          await window.getByRole("button", { name: "Larger terminal text" }).click()
        }
        for (const [width, height] of SIZES) {
          await resize(app, window, width, height)
          await test.step(`${size} text at ${width}`, async () => {
            await expect.poll(() => listOf(window)).toEqual({ scrolls: false, result: true })
            await expect.poll(() => rowsOf(window)).toBeGreaterThanOrEqual(ROWS)
            await expectLine(app, window, site, TITLE, "main")
            await window.screenshot({ path: `artifacts/screens/together-${size}-${width}.png` })
          })
        }
      }
    })
  })
}

test("#19 #25 #37 an update, a stopped change, the list of changes and the agent picker share the window at every size", async ({ computer, products, start }) => {
  const { mentat } = products
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  mentat.records.set(SEGMENT, { title: "Solo developers" })
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["mentat"])
  const site = siteOf(app, mentat)
  if (!site) throw new Error("Mentat has no view")
  const ask = (tool: string, request: object) => computer.ask(CLAUDE.command, tool, { request })
  await ask("mentat_update_entry", { projectId: PROJECT, entryId: SEGMENT, title: TITLE })
  await expectLine(app, window, site, TITLE, "main")
  await tell(app, { status: "ready", version: "0.2.0" })
  await send(app, { type: "sites", tabs: [{ product: "mentat", access: "member", load: "ready", held: true }], active: "mentat" })
  const stopped = window.locator(".right .notice")
  await expect(stopped).toContainText("Workbench stopped a change on this page")
  await answerRestart(app, [
    { kind: "session", id: PROJECT, agent: "claude-code" }, { kind: "changes", count: 1 },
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
      /** No message covers the website or another one. */
      const expectRoom = async () => {
        await expectToFit(window)
        await expect.poll(async () => (await listOf(window)).scrolls).toBe(false)
        for (const button of [update, picker, stopped.getByRole("button", { name: "Close" })]) await expect(button).toBeInViewport({ ratio: 1 })
        await expect.poll(async () => (await views(app)).find(({ visible }) => visible)?.bounds).toEqual(await slotOf(window))
      }
      await test.step(`${size} text at ${width}`, async () => {
        await expectRoom()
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
        await expect(restart).toContainText("Restarting ends the Claude Code session and whatever it is doing. The console’s list of one change goes away. The change stays saved.")
        await shot("restart")
        await expectRoom()
        for (const name of ["Restart now", "Not now"]) await expect(restart.getByRole("button", { name })).toBeInViewport({ ratio: 1 })
        await restart.getByRole("button", { name: "Not now" }).click()
        await expect(restart).toHaveCount(0)
      })
    }
  }
})

test("#13 #27 showing changes and asking the site about a record leave no token readable on the computer", async ({ computer, products, start }) => {
  const { mentat } = products
  mentat.projects = [{ id: PROJECT, name: "Workbench", records: [] }]
  mentat.records.set(SEGMENT, { title: "Solo developers" })
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["mentat"])
  const site = siteOf(app, mentat)
  if (!site) throw new Error("Mentat has no view")
  await computer.ask(CLAUDE.command, "mentat_update_entry", { request: { projectId: PROJECT, entryId: SEGMENT, title: "Solo" } })
  await expectLine(app, window, site, "Solo", "main")
  await window.getByRole("button", { name: "Solo", exact: true }).click()
  await expectLine(app, window, site, "Solo", "main")
  await leave(app)

  const entries = await readdir(computer.data, { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(({ parentPath, name }) => join(parentPath, name))
  expect(files.some(file => file.includes("claude-code.default.mentat"))).toBe(true)
  const readable: string[] = []
  // The tokens of the agent's access, of its renewal and of the member's site, as the fake product writes them.
  for (const file of files) if (/refresh-\d|\.signature|\.site-token/.test(await readFile(file, "latin1"))) readable.push(file)
  expect(readable).toEqual([])
})
