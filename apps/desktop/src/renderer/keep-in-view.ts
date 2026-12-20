import { endInView } from "./connector.ts"

/**
 * Brings one item of a scrolling list into view and keeps it there while the window, its text or the items around it
 * change size. The member can scroll it away, and then it stays away. `end` names the text that matters most, for a list
 * that is lower than the item. `left` is where the member left the list, if they come back to it.
 */
export function keepInView(list: HTMLElement, item: HTMLElement, end: () => HTMLElement, left?: number): () => void {
  let kept = true
  let size = ""
  const sizeNow = () => [list.clientWidth, list.clientHeight, list.scrollHeight].join()
  const bring = () => {
    size = sizeNow()
    if (!kept) return
    item.scrollIntoView({ block: "nearest" })
    // An item higher than the list shows its first line.
    if (!endInView(end(), list)) end().scrollIntoView({ block: "end" })
  }
  const scrolled = () => {
    // A list that changed size scrolls by itself too, and that says nothing about what the member wants to see.
    if (size !== sizeNow()) bring()
    // One that is lower than a line shows nobody the end, wherever it is scrolled.
    else if (list.clientHeight >= (end().getClientRects()[0]?.height ?? 0)) kept = endInView(end(), list) !== undefined
  }
  const sizes = new ResizeObserver(bring)
  const watch = () => { for (const element of [list, ...list.children]) sizes.observe(element) }
  const items = new MutationObserver(watch)
  items.observe(list, { childList: true })
  watch()
  list.addEventListener("scroll", scrolled)
  if (left === undefined) bring()
  else {
    size = sizeNow()
    list.scrollTop = left
    scrolled()
  }
  return () => {
    items.disconnect()
    sizes.disconnect()
    list.removeEventListener("scroll", scrolled)
  }
}
