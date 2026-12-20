import type { Page } from "@playwright/test"

import { AGENTS, connectAgent, dataOf, textOf } from "./agent-session.ts"
import { changes, expectLine, messages } from "./line.ts"
import { expect, resize, screen, siteOf, test, type Products } from "./workbench.ts"

const [CLAUDE] = AGENTS
const ITEMS = [["KWB-1", "The nightly payroll export to the bank times out"], ["KWB-2", "Approve the new canteen menu for spring"]] as const
const QUESTION = { question: "Who should approve the menu?", options: ["Me", "Ramona", "Someone else"] }

function listOf(products: Products) {
  products.fuseki.projects = [{ id: "KWB", name: "Workbench", records: [] }]
  for (const [code, title] of ITEMS) products.fuseki.records.set(code, { title })
  return {
    title: "Fuseki · Workbench", summary: "2 open",
    rows: ITEMS.map(([code, title]) => ({ webUrl: products.fuseki.addressOf(code), title, state: "To do" })),
  }
}

const question = (window: Page) => messages(window).getByRole("group", { name: QUESTION.question })

for (const agent of AGENTS) {
  test(`${agent.name} puts a list, a change and a question into the console, in the order they came`, async ({ computer, products, start }) => {
    const list = listOf(products)
    const { app, window } = await connectAgent({ computer, products, start }, agent, ["fuseki"])
    const ask = (tool: string, input: object) => computer.ask(agent.command, tool, input)

    expect(dataOf(await ask("show_list", list))).toEqual({ rows: 2 })
    const card = messages(window).getByRole("region", { name: list.title })
    await expect(card.locator("header")).toHaveText("Fuseki · Workbench2 open")
    await expect(card.getByRole("listitem")).toHaveText(ITEMS.map(([code, title]) => `${code}${title}To do`))

    // A press on a row opens its record and draws the line from that row.
    await card.getByRole("button", { name: ITEMS[1][1] }).click()
    const site = siteOf(app, products.fuseki)
    if (!site) throw new Error("Fuseki has no view")
    await expect.poll(() => site.url()).toBe(products.fuseki.addressOf("KWB-2"))
    await expectLine(app, window, site, ITEMS[1][1], "[data-entity='KWB-2']")

    // A change shows its own message, and opens its record by itself.
    await ask("fuseki_update_work_item", { request: { referenceCode: "KWB-1", title: "Payroll export fixed" } })
    await expect(changes(window).last()).toHaveText("KWB-1Payroll export fixedUpdated")
    await expectLine(app, window, site, "Payroll export fixed", "[data-entity='KWB-1']")

    const answer = ask("ask", QUESTION)
    await expect(question(window)).toBeVisible()
    await expect(window.locator(".status [role=status]")).toHaveText(`${agent.name} needs an answerF6`)
    await expect(window.getByRole("group", { name: "Sessions" }).getByRole("button", { name: /needs an answer$/ })).toBeVisible()
    await expect(changes(window)).toHaveCount(3)
    await window.screenshot({ path: `artifacts/screens/messages-${agent.command}.png` })
    await question(window).getByRole("button", { name: "Ramona" }).click()
    expect(dataOf(await answer)).toEqual({ answer: "Ramona" })
    await expect(question(window).getByRole("button", { name: "Ramona" })).toHaveAttribute("aria-pressed", "true")
    await expect(question(window).getByRole("button", { name: "Me", exact: true })).toBeDisabled()
    await expect(question(window)).toContainText(`${agent.name} has the answer.`)
    await expect(window.locator(".status [role=status]")).toHaveText(`${agent.name} ready`)
    expect(products.fuseki.changed).toEqual(["Payroll export fixed"])
  })
}

test("the keyboard moves between the terminal and the messages with F6, and answers there", async ({ computer, products, start }) => {
  const { window } = await connectAgent({ computer, products, start }, CLAUDE, ["fuseki"])
  const terminal = window.getByRole("region", { name: "Claude Code terminal" })
  await terminal.locator("textarea").focus()
  const answer = computer.ask("claude", "ask", QUESTION)
  await expect(question(window)).toBeVisible()
  await window.keyboard.press("F6")
  await expect(question(window).getByRole("button", { name: "Me", exact: true })).toBeFocused()
  await window.keyboard.press("Tab")
  await expect(question(window).getByRole("button", { name: "Ramona" })).toBeFocused()
  await window.keyboard.press("Escape")
  await expect(terminal.locator("textarea")).toBeFocused()
  await window.keyboard.press("F6")
  await window.keyboard.press("Enter")
  expect(dataOf(await answer)).toEqual({ answer: "Me" })
  // The answer gives the keyboard back to the terminal. With no button left, F6 brings it to the messages, which scroll.
  await expect(terminal.locator("textarea")).toBeFocused()
  await window.keyboard.press("F6")
  await expect(messages(window)).toBeFocused()
})

test("a message is plain text, links only to the records of the three sites, and stays within its limits", async ({ computer, products, start }) => {
  const list = listOf(products)
  const { window } = await connectAgent({ computer, products, start }, CLAUDE, ["fuseki"])
  const ask = (tool: string, input: object) => computer.ask("claude", tool, input)
  const refused = async (tool: string, input: object) => textOf(await ask(tool, input))

  expect(await refused("show_list", { ...list, rows: [...list.rows, { webUrl: "https://example.com/dashboard/items/KWB-1", title: "Elsewhere" }] }))
    .toContain("Row 3 is no record's own page")
  expect(await refused("show_list", { ...list, rows: [{ webUrl: "https://fuseki.dev/dashboard", title: "A list" }] })).toContain("Row 1 is no record's own page")
  expect(await refused("show_list", { ...list, title: "Fuseki\u202e · evil" })).toContain("control characters")
  expect(await refused("show_list", { ...list, rows: Array.from({ length: 26 }, () => list.rows[0]) })).toMatch(/at most 25|<=25/)
  expect(await refused("ask", { question: "Pick", options: ["One"] })).toMatch(/at least 2|>=2/)
  expect(await refused("ask", { question: "Pick", options: ["One", "one"] })).toContain("Give every answer once")
  await expect(changes(window)).toHaveCount(0)

  const markup = "<img src=x onerror=alert(1)><a href='https://example.com'>Read</a>"
  expect(dataOf(await ask("show_list", { ...list, title: markup }))).toEqual({ rows: 2 })
  const card = messages(window).getByRole("region", { name: markup })
  await expect(card.locator("header span").first()).toHaveText(markup)
  await expect(messages(window).locator("img, a")).toHaveCount(0)
})

test("the messages stay readable at 390 px and with larger text, and leave the terminal its rows", async ({ computer, products, start }) => {
  const list = listOf(products)
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["fuseki"])
  await computer.ask("claude", "show_list", list)
  const answer = computer.ask("claude", "ask", QUESTION)
  await expect(question(window)).toBeVisible()
  await window.getByRole("button", { name: "Console options" }).click()
  await window.getByRole("button", { name: "Larger terminal text" }).click()
  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    await resize(app, window, width, height)
    const fits = await messages(window).evaluate(strip => ({
      across: strip.scrollWidth <= strip.clientWidth + 1,
      buttons: [...strip.querySelectorAll("[role=group] button")].every(button => button.getBoundingClientRect().width >= 44),
    }))
    expect(fits).toEqual({ across: true, buttons: true })
    const rows = await screen(window, "Claude Code terminal").evaluate(pane => pane.getBoundingClientRect().height)
    expect(rows).toBeGreaterThan(60)
    await window.screenshot({ path: `artifacts/screens/messages-${width}-larger.png` })
  }
  await question(window).getByRole("button", { name: "Someone else" }).click()
  expect(dataOf(await answer)).toEqual({ answer: "Someone else" })
})
