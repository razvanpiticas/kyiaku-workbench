import type { Locator } from "@playwright/test"

import { expect } from "./workbench.ts"

/** Nothing of the open question is cut off: not its choices, not its frame, and none of these facts. */
export async function expectWholeQuestion(panel: Locator, facts: readonly string[]): Promise<void> {
  for (const name of ["Cancel", "Delete"]) await expect(panel.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 })
  await expect.poll(() => panel.evaluate(element => {
    const console = element.closest(".console")?.getBoundingClientRect()
    const { left, right, bottom } = element.getBoundingClientRect()
    return console !== undefined && left >= console.left && right <= console.right && bottom <= console.bottom && element.scrollWidth <= element.clientWidth
      && [...element.querySelectorAll("button")].every(button => button.getBoundingClientRect().bottom <= bottom)
  })).toBe(true)
  await expect.poll(() => panel.evaluate(unseen, facts)).toEqual([])
}

/** The facts that aren't completely in view. */
function unseen(element: Element, facts: readonly string[]): string[] {
  const question = element.querySelector(".question")
  if (!question) throw new Error("There is no question")
  const area = question.getBoundingClientRect()
  const texts = document.createTreeWalker(question, NodeFilter.SHOW_TEXT)
  const missing = new Set(facts)
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    for (const fact of facts) {
      const at = node.textContent?.indexOf(fact) ?? -1
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + fact.length)
      const inside = [...range.getClientRects()].every(({ top, bottom, left, right }) =>
        top >= area.top - 1 && bottom <= area.bottom + 1 && left >= area.left - 1 && right <= area.right + 1 && bottom <= innerHeight)
      if (inside) missing.delete(fact)
    }
  }
  return [...missing]
}
