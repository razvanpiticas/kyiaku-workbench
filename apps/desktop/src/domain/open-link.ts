/** A page of a product that a link outside of Workbench asked for. */
export interface OpenLink {
  readonly product: "benevox"
  /** The page's place on the product's own site, wherever that site answers. */
  readonly path: string
}

/** The list of projects of the video editor, and one project. No other page opens this way. */
const PAGE = /^\/dashboard\/editor(?:\/projects\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?$/i

/** True for an argument that is a link of this Workbench, whatever it names. */
export function isLink(argument: string, scheme: string): boolean {
  return argument.toLowerCase().startsWith(`${scheme}:`)
}

/**
 * The page that a start of Workbench was asked for. Anybody can write such a link, so everything but the few pages it is
 * meant for counts as none. The arguments come in any order, and Chromium adds its own.
 */
export function linkFrom(args: readonly string[], scheme: string): OpenLink | undefined {
  const link = args.find(argument => isLink(argument, scheme))
  const start = `${scheme}://benevox`
  if (link?.slice(0, start.length).toLowerCase() !== start) return undefined
  const path = link.slice(start.length)
  return PAGE.test(path) ? { product: "benevox", path } : undefined
}
