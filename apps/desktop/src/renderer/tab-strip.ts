/** A stretch of the strip of tabs, in pixels across the window. */
export interface Span {
  readonly left: number
  readonly right: number
}

/** Sizes are rounded to parts of pixels, which hide nothing. */
const SLACK = 1

/** How many tabs are cut off on each side of what the strip shows. A tab that is cut off at all counts. */
export function outOfView(view: Span, tabs: readonly Span[]): { readonly before: number, readonly after: number } {
  return {
    before: tabs.filter(({ left }) => left < view.left - SLACK).length,
    after: tabs.filter(({ right }) => right > view.right + SLACK).length,
  }
}
