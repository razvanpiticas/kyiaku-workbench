import { endInView } from "./connector.ts"

/**
 * Brings one item of a scrolling list into view and keeps it there while the window, its text or the items around it
 * change size. The member can scroll it away, and then it stays away.
 */
export function keepInView(list: HTMLElement, item: HTMLElement, title: HTMLElement): () => void {
  let kept = true
  let size = ""
  const sizeNow = () => [list.clientWidth, list.clientHeight, list.scrollHeight].join()
  const bring = () => {
    size = sizeNow()
    if (!kept) return
    item.scrollIntoView({ block: "nearest" })
    // An item higher than the list shows its first line, and the line to the website starts at the end of the title.
    if (!endInView(title, list)) title.scrollIntoView({ block: "end" })
  }
  const scrolled = () => {
    // A list that changed size scrolls by itself too, and that says nothing about what the member wants to see.
    if (size === sizeNow()) kept = endInView(title, list) !== undefined
    else bring()
  }
  const sizes = new ResizeObserver(bring)
  const watch = () => { for (const element of [list, ...list.children]) sizes.observe(element) }
  const items = new MutationObserver(watch)
  items.observe(list, { childList: true })
  watch()
  list.addEventListener("scroll", scrolled)
  bring()
  return () => {
    items.disconnect()
    sizes.disconnect()
    list.removeEventListener("scroll", scrolled)
  }
}
