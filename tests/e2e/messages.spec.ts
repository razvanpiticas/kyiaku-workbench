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
/** An older message, folded to one line. Its name is what the line says. */
const folded = (window: Page, name: string) => messages(window).getByRole("button", { name, exact: true, expanded: false })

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
    // The list is older now, so it folds to its title and count.
    await expect(card).toHaveCount(0)
    await expect(changes(window).first()).toHaveText("Fuseki · Workbench2 records")
    await expect(folded(window, "Fuseki · Workbench, 2 records")).toBeVisible()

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

    // A newer message folds the answered question to the question and its answer. A press opens any of them, and folds it again.
    await ask("show_list", { ...list, title: "Fuseki · Later" })
    await expect(folded(window, `${QUESTION.question} Answered Ramona`)).toHaveText(`${QUESTION.question}Ramona`)
    await folded(window, "Fuseki · Workbench, 2 records").click()
    await expect(card.getByRole("listitem")).toHaveCount(2)
    // The line that folds it lies where the one that opened it was, and Workbench takes a fast second press for a double click.
    await window.waitForTimeout(600)
    await card.getByRole("button", { name: "Fuseki · Workbench, 2 open", expanded: true }).click()
    await expect(card).toHaveCount(0)
    await window.waitForTimeout(600)
    await folded(window, `${QUESTION.question} Answered Ramona`).click()
    await expect(question(window).getByRole("button", { name: "Ramona" })).toHaveAttribute("aria-pressed", "true")
    await window.screenshot({ path: `artifacts/screens/messages-${agent.command}-folded.png` })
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

  // An older message opens with Enter and folds again, and the keyboard stays on it.
  await computer.ask("claude", "show_list", listOf(products))
  await window.keyboard.press("Escape")
  await window.keyboard.press("F6")
  await expect(messages(window).getByRole("button", { name: ITEMS[1][1] })).toBeFocused()
  await window.keyboard.press("Shift+Tab")
  await window.keyboard.press("Shift+Tab")
  await expect(folded(window, `${QUESTION.question} Answered Me`)).toBeFocused()
  await window.keyboard.press("Enter")
  await expect(messages(window).getByRole("button", { name: QUESTION.question, expanded: true })).toBeFocused()
  await expect(question(window).getByRole("button", { name: "Me", exact: true })).toHaveAttribute("aria-pressed", "true")
  await window.keyboard.press("Enter")
  await expect(folded(window, `${QUESTION.question} Answered Me`)).toBeFocused()
  await window.keyboard.press("Escape")
  await expect(terminal.locator("textarea")).toBeFocused()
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

test("the messages stay readable at 390 px and with the largest text, and leave the terminal its rows", async ({ computer, products, start }) => {
  const list = listOf(products)
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, ["fuseki"])
  await computer.ask("claude", "show_list", list)
  await computer.ask("claude", "show_list", { ...list, title: "Fuseki · A list with a title that is much too long to stand in one line of a narrow console" })
  const answer = computer.ask("claude", "ask", QUESTION)
  await expect(question(window)).toBeVisible()
  await window.getByRole("button", { name: "Console options" }).click()
  await window.getByRole("radio", { name: "Largest terminal text" }).click()
  for (const [width, height] of [[390, 844], [1440, 900]] as const) {
    await resize(app, window, width, height)
    const fits = await messages(window).evaluate(strip => ({
      across: strip.scrollWidth <= strip.clientWidth + 1,
      buttons: [...strip.querySelectorAll("[role=group] button")].every(button => button.getBoundingClientRect().width >= 44),
      // Every older message is one line.
      folded: [...strip.querySelectorAll(".folded button")].map(button => button.scrollWidth <= button.clientWidth + 1 && button.getBoundingClientRect().height < 3 * parseFloat(getComputedStyle(button).fontSize)),
    }))
    expect(fits).toEqual({ across: true, buttons: true, folded: [true, true] })
    const rows = await screen(window, "Claude Code terminal").evaluate(pane => pane.getBoundingClientRect().height)
    expect(rows).toBeGreaterThan(60)
    await window.screenshot({ path: `artifacts/screens/messages-${width}-largest.png` })
  }
  await question(window).getByRole("button", { name: "Someone else" }).click()
  expect(dataOf(await answer)).toEqual({ answer: "Someone else" })
})
