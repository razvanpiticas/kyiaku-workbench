import type { ElectronApplication, Page } from "@playwright/test"

import { expect, slotOf } from "./workbench.ts"

/** How long Workbench looks for a record on its page before it says that it can't be marked. */
export const MARK_WAIT_MS = 15_000
/** What the agent put into the console of the tab on screen. */
export const messages = (window: Page) => window.getByRole("list", { name: /^Messages of / })
/** One for each message: a record, a list or a question. The rows of a list stand inside its message. */
export const changes = (window: Page) => messages(window).locator(":scope > li")
/** The window's half of the line. Nothing comes back while none is drawn. */
export const path = (window: Page) => window.locator(".thread path").evaluateAll(([line]) => line?.getAttribute("d") ?? null)

/** Colour of points on the live page of the visible site, or on the window's own page, each in that page's pixels. */
export function colours(app: ElectronApplication, points: readonly (readonly [number, number])[], part: "site" | "window" = "site"): Promise<string[]> {
  return app.evaluate(async ({ BrowserWindow }, [at, drawnIn]) => {
    const host = BrowserWindow.getAllWindows()[0]
    const site = host?.contentView.children.find(child => "webContents" in child && child.getVisible()) as Electron.WebContentsView | undefined
    const bounds = drawnIn === "site" ? site?.getBounds() : host?.getContentBounds()
    if (!bounds) throw new Error("Nothing to look at")
    // A size of whole pixels at every display scale of the tests. Any other is stretched by a part of one, and blurs lines.
    const [across, down] = [bounds.width, bounds.height].map(size => Math.floor(size / 4) * 4) as [number, number]
    const image = await (drawnIn === "site" ? site : host)?.webContents.capturePage({ x: 0, y: 0, width: across, height: down })
    if (!image) throw new Error("Nothing to look at")
    const { width } = image.getSize(1)
    const scale = width / across
    const pixels = image.toBitmap()
    return at.map(([x, y]) => {
      const start = (Math.floor(y * scale) * width + Math.floor(x * scale)) * 4
      return [pixels[start + 2], pixels[start + 1], pixels[start]].join()
    })
  }, [points, part] as const)
}
const LINE = "250,93,65"

/** Which points of the site carry the outline or the line. */
export async function areDrawn(app: ElectronApplication, points: readonly (readonly [number, number])[]): Promise<boolean[]> {
  const around = [-0.5, 0, 0.5, 1].flatMap(x => [-0.5, 0, 0.5, 1].map(y => [x, y] as const))
  const found = await colours(app, points.flatMap(([x, y]) => around.map(([right, down]) => [x + right, y + down] as const)))
  return points.map((_, index) => found.slice(index * around.length, (index + 1) * around.length).includes(LINE))
}

/** The screen's pixels from three above to three below a level stretch of the line: "line", or the colour in its place. */
export async function acrossLine(app: ElectronApplication, part: "site" | "window", scale: number, [x, y]: readonly [number, number]): Promise<string[]> {
  const row = Math.floor(y * scale)
  const found = await colours(app, [-3, -2, -1, 0, 1, 2, 3].map(step => [x, (row + step + 0.5) / scale] as const), part)
  return found.map(colour => colour === LINE ? "line" : colour)
}

/** What the browser itself says is in view of an element. */
const visiblePart = (element: Element) => new Promise<{ x: number, y: number, height: number }>(resolve => {
  new IntersectionObserver(([entry], observer) => {
    observer.disconnect()
    const { x, y, height } = entry?.intersectionRect ?? new DOMRect()
    resolve({ x, y, height })
  }).observe(element)
})

/** Where the record is on the site, and proof that the two halves of one line lead from its title to it. */
export async function expectLine(app: ElectronApplication, window: Page, site: Page, title: string, record: string): Promise<void> {
  // A live site draws its record only after several requests.
  await expect.poll(() => path(window), { timeout: 40_000 }).toMatch(/^M/)
  const marked = site.locator(record)
  await expect(async () => {
    const [box, slot, d, end] = await Promise.all([
      marked.evaluate(visiblePart), slotOf(window), path(window),
      window.getByRole("button", { name: title }).last().locator("span").evaluate(element => {
        const { right, top, bottom } = [...element.getClientRects()].at(-1) ?? new DOMRect()
        return { right, middle: (top + bottom) / 2 }
      }),
    ])
    const [, x, y] = /^M([\d.]+) ([\d.]+)/.exec(d ?? "") ?? []
    const height = Number(/(?:V([\d.]+))?H[\d.]+$/.exec(d ?? "")?.[1] ?? y) - slot.y
    expect(Number(x)).toBeGreaterThan(Math.min(end.right, slot.x - 7))
    expect(Number(x)).toBeLessThan(slot.x)
    expect(Math.abs(Number(y) - end.middle)).toBeLessThan(4)
    expect(Math.abs(height - (box.y + box.height / 2))).toBeLessThan(1.5)
    expect(d?.endsWith(`H${slot.x}`)).toBe(true)
    // The website's half runs level from its edge to the outline.
    expect(await areDrawn(app, [[2, height], [Math.max(box.x - 3, 2), height], [box.x, box.y + 8]])).toEqual([true, true, true])
  }).toPass()
}

/** Neither half is drawn. The outline may stay when only the title is gone. */
export async function expectNoLine(app: ElectronApplication, window: Page): Promise<void> {
  await expect.poll(() => path(window)).toBeNull()
  await expect.poll(async () => (await colours(app, Array.from({ length: 60 }, (_, index) => [2, index * 10 + 5] as const))).includes(LINE)).toBe(false)
}
