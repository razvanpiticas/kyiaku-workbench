import type { ElectronApplication, Page } from "@playwright/test"

import type { Computer } from "../fixtures/computer.ts"
import { AGENTS, connectAgent, dataOf, openSite, textOf } from "./agent-session.ts"
import { areDrawn, colours } from "./line.ts"
import { expect, siteOf, test, type Products } from "./workbench.ts"

const [CLAUDE] = AGENTS
const RECORD = "00000000-0000-4000-8000-000000000001"
const PAGE = `<style>body{margin:0;font:16px sans-serif;background:#fff}p,button,main{margin:20px 40px}</style>
  <h1>Videos</h1>
  <p id="intro">Launch <b>the first</b> video today.</p>
  <button id="save" onclick="out.textContent = 'saved'">Save</button>
  <label>Search <input id="search" onkeydown="if (event.key === 'Enter') out.textContent = 'sent ' + value"></label>
  <label>Publish on <input id="day" type="date"></label>
  <label>Password <input id="secret" type="password"></label>
  <main data-entity="${RECORD}" style="width:300px;height:60px">The record</main>
  <p>Twice</p><p>Twice</p>
  <div id="list" style="height:120px;overflow:auto;margin:0 40px"><div style="height:600px"><p style="margin-top:400px">Far down here</p></div></div>
  <p id="out">nothing yet</p>`

interface Marked { readonly marks?: string[], readonly covered?: string[], readonly removed?: number, readonly text?: string }

async function open({ computer, products, start }: { computer: Computer, products: Products, start: Parameters<typeof connectAgent>[0]["start"] }) {
  products.benevox.page = PAGE
  const { app, window } = await connectAgent({ computer, products, start }, CLAUDE, [])
  await openSite(products, app, window, "benevox")
  const site = siteOf(app, products.benevox)
  if (!site) throw new Error("Benevox has no view")
  const ask = (tool: string, input?: object) => computer.ask(CLAUDE.command, tool, input)
  return { app, window, site, ask }
}

/** The middle of the bottom of an element, and of its first line of words. */
const placeOf = (site: Page, selector: string) => site.locator(selector).evaluate(element => {
  const range = document.createRange()
  range.selectNodeContents(element)
  const { left, right, top, bottom } = range.getClientRects()[0] ?? new DOMRect()
  return { x: (left + right) / 2, y: (top + bottom) / 2, under: bottom + 1.5 }
})

/** The middle of the space in "the first", where no letter covers the highlight. */
const spaceIn = (site: Page) => site.locator("#intro b").evaluate(element => {
  const range = document.createRange()
  const [words] = element.childNodes
  if (!words) throw new Error("The words are gone")
  range.setStart(words, 3)
  range.setEnd(words, 4)
  const { left, right, top, bottom } = range.getBoundingClientRect()
  return { x: (left + right) / 2, y: (top + bottom) / 2 }
})

/** True where the page shows the highlight's colour over white. */
async function isHighlighted(app: ElectronApplication, x: number, y: number): Promise<boolean> {
  const [colour = ""] = await colours(app, [[x, y]])
  const [red = 0, green = 0, blue = 0] = colour.split(",").map(Number)
  return red > 240 && green < 235 && blue < 230
}

test("#C an agent highlights words, underlines a control and outlines a record, and the marks follow the page", async ({ computer, products, start }) => {
  const { app, site, ask } = await open({ computer, products, start })
  const highlight = dataOf<Marked>(await ask("mark", { text: "Launch the first" }))
  expect(highlight).toMatchObject({ product: "Benevox", marks: ["m1"] })
  const words = await spaceIn(site)
  await expect.poll(() => isHighlighted(app, words.x, words.y)).toBe(true)

  expect(dataOf<Marked>(await ask("mark", { name: "Save", style: "underline" })).marks).toEqual(["m2"])
  const save = async () => placeOf(site, "#save")
  await expect.poll(async () => areDrawn(app, [[(await save()).x, (await save()).under]])).toEqual([true])
  expect(dataOf<Marked>(await ask("mark", { record: RECORD, style: "outline" })).marks).toEqual(["m3"])
  const box = await site.locator("main").boundingBox()
  await expect.poll(() => areDrawn(app, [[(box?.x ?? 0) + 1, (box?.y ?? 0) + 30]])).toEqual([true])

  // Something that lies out of view in a scrolling part comes into view.
  expect(dataOf<Marked>(await ask("mark", { text: "Far down here" })).marks).toEqual(["m4"])
  expect(await site.locator("#list").evaluate(list => list.scrollTop)).toBeGreaterThan(200)

  // The control moves, and the site draws the words anew.
  await site.locator("#save").evaluate(button => { button.style.marginLeft = "240px" })
  await expect.poll(async () => areDrawn(app, [[(await save()).x, (await save()).under]])).toEqual([true])
  await site.locator("#intro").evaluate(intro => { intro.innerHTML = "Launch <b>the first</b> video today." })
  await expect.poll(async () => isHighlighted(app, (await spaceIn(site)).x, words.y)).toBe(true)

  // Another page of the site, without a document, has none of them. Back on this one they are there again.
  await site.evaluate(() => history.pushState({}, "", "/dashboard/studio"))
  await expect.poll(() => isHighlighted(app, words.x, words.y)).toBe(false)
  await site.evaluate(() => history.back())
  await expect.poll(() => isHighlighted(app, words.x, words.y)).toBe(true)
  await site.screenshot({ path: "artifacts/screens/marks.png" })

  expect(dataOf<Marked>(await ask("unmark", { mark: "m2" }))).toEqual({ removed: 1 })
  await expect.poll(async () => areDrawn(app, [[(await save()).x, (await save()).under]])).toEqual([false])
  expect(textOf(await ask("unmark", { mark: "m2" }))).toBe("This session has no mark m2 on the page.")
  expect(dataOf<Marked>(await ask("unmark"))).toEqual({ removed: 3 })
  await expect.poll(() => isHighlighted(app, words.x, words.y)).toBe(false)
})

test("#C what can't be named exactly once is refused with the reason, and nth picks one", async ({ computer, products, start }) => {
  const { ask } = await open({ computer, products, start })
  expect(textOf(await ask("mark", { text: "No such words" }))).toBe("Nothing on the page fits. Read the page to see what is there.")
  expect(textOf(await ask("mark", { text: "Twice" }))).toBe("More than one part of the page fits. Add nth, or use a handle from read_page.")
  expect(dataOf<Marked>(await ask("mark", { text: "Twice", nth: 2 })).marks).toEqual(["m1"])
  expect(textOf(await ask("mark", { text: "Twice", name: "Save" }))).toContain("exactly one of handle, name, text and record")
  expect(textOf(await ask("type", { name: "Password", text: "x" }))).toBe("That is a field for a password, code or card. Only the member fills it in.")
  expect(textOf(await ask("mark", { name: "Password" }))).toBe("That is a field for a password, code or card. Only the member fills it in.")
})

test("#C marks stay through the agent's own load of the page, and go with the member's", async ({ computer, products, start }) => {
  const { app, window, site, ask } = await open({ computer, products, start })
  await ask("mark", { name: "Save", style: "underline" })
  const under = async () => areDrawn(app, [[(await placeOf(site, "#save")).x, (await placeOf(site, "#save")).under]])
  await expect.poll(under).toEqual([true])
  await ask("navigate", { webUrl: "https://benevox.dev/dashboard" })
  await expect.poll(under).toEqual([true])
  await window.getByRole("button", { name: "Reload website" }).click()
  await expect(site.locator("#save")).toBeVisible()
  await expect.poll(under).toEqual([false])
  expect(dataOf<Marked>(await ask("unmark"))).toEqual({ removed: 0 })
})

test("#C several steps go in one call, wait for each other and end with a reading", async ({ computer, products, start }) => {
  const { site, ask } = await open({ computer, products, start })
  const done = dataOf<Marked>(await ask("act", { read: true, steps: [
    { action: "type", name: "Search", text: "launch", enter: true },
    { action: "mark", text: "sent launch" },
    { action: "type", name: "Publish on", text: "2026-12-31" },
    { action: "click", name: "Save" },
    { action: "scroll", deltaY: 200 },
  ] }))
  expect(done).toMatchObject({ product: "Benevox", marks: ["m1"] })
  expect(done.text).toContain("saved")
  expect(await site.locator("#day").inputValue()).toBe("2026-12-31")
  // The first step that fails ends it, and says what was done before.
  const failed = await ask("act", { steps: [{ action: "click", name: "Save" }, { action: "type", name: "Publish on", text: "the last day" }, { action: "click", name: "Save" }] })
  expect(textOf(failed)).toBe("Step 2 (type): This field doesn't take that. Write a date as 2026-12-31 and a time as 14:30. Step 1 was done.")
  await site.locator("#secret").focus()
  expect(textOf(await ask("press", { key: "Enter" }))).toBe("The keyboard is in a field for a password, code or card. Only the member types there.")
})
