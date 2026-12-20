import { z } from "zod"

/** What an interactive agent can do with the website the member sees. The names are the tools' names on the wire. */
export const PAGE_ACTION = {
  read: "read_page",
  currentView: "current_view",
  screenshot: "screenshot",
  navigate: "navigate",
  click: "click",
  type: "type",
  scroll: "scroll",
  show: "show",
} as const
export type PageAction = (typeof PAGE_ACTION)[keyof typeof PAGE_ACTION]

/** What an agent can ask about several products at once. Each product's own tools stand in a server of their own. */
export const SOURCE_ACTION = {
  list: "list_sources",
  compare: "compare",
} as const

const MAX_TEXT = 10_000
const MAX_SCROLL = 10_000
const MAX_ADDRESS = 2048
const MAX_SOURCES = 8
const MAX_SEARCH = 200

const nothing = z.strictObject({})
const handle = z.string().regex(/^e\d+-\d+$/).describe("The handle of a control, as the latest read_page answered it.")

export const pageInputSchema = {
  [PAGE_ACTION.read]: nothing,
  [PAGE_ACTION.currentView]: nothing,
  [PAGE_ACTION.screenshot]: nothing,
  [PAGE_ACTION.navigate]: z.strictObject({
    webUrl: z.url({ protocol: /^https$/ }).max(MAX_ADDRESS).describe("The full address of a page of a product's own website."),
  }),
  [PAGE_ACTION.click]: z.strictObject({ handle }),
  [PAGE_ACTION.type]: z.strictObject({
    handle,
    text: z.string().max(MAX_TEXT).describe("Replaces what the field holds. Empty text clears it."),
  }),
  [PAGE_ACTION.scroll]: z.strictObject({
    deltaY: z.int().min(-MAX_SCROLL).max(MAX_SCROLL).describe("Pixels to scroll down. A negative number scrolls up."),
  }),
  [PAGE_ACTION.show]: z.strictObject({
    webUrl: z.url({ protocol: /^https$/ }).max(MAX_ADDRESS).describe("The address of one record's own page: a Mentat canvas entry, a Fuseki work item or a Benevox video."),
  }),
} as const

export const sourceInputSchema = {
  [SOURCE_ACTION.list]: z.strictObject({
    search: z.string().trim().min(1).max(MAX_SEARCH).optional().describe("Words of the project's name or id, in any order. Leave it out for the first projects of every product."),
  }),
  [SOURCE_ACTION.compare]: z.strictObject({
    sources: z.array(z.strictObject({
      product: z.string().min(1).describe("The product, as list_sources names it."),
      project: z.string().min(1).describe("The project's id or its exact name, as list_sources answered them."),
      tool: z.string().min(1).describe("One of the product's own read-only tools that take a project, by the product's name for it, such as list_work_items."),
      request: z.record(z.string(), z.unknown()).default({}).describe("The tool's own request. Leave the project out of it."),
    })).min(1).max(MAX_SOURCES),
  }),
} as const
export type SourceSearch = z.infer<(typeof sourceInputSchema)[typeof SOURCE_ACTION.list]>
export type SourceRequest = z.infer<(typeof sourceInputSchema)[typeof SOURCE_ACTION.compare]>["sources"][number]
