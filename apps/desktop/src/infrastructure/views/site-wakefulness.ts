import type { WebContents } from "electron"

/** Pages that somebody needs awake, and how many do. */
const needed = new WeakMap<WebContents, number>()

/**
 * Keeps a site's page at full speed while its tab is hidden, until the returned function runs. Chromium slows such a page
 * down and stops drawing it. Several may need the same page, and it rests only when none does any more.
 */
export function keepAwake(contents: WebContents): () => void {
  const others = needed.get(contents) ?? 0
  needed.set(contents, others + 1)
  if (others === 0) contents.setBackgroundThrottling(false)
  let isAwake = true
  return () => {
    if (!isAwake) return
    isAwake = false
    const left = (needed.get(contents) ?? 1) - 1
    needed.set(contents, left)
    if (left === 0 && !contents.isDestroyed()) contents.setBackgroundThrottling(true)
  }
}
