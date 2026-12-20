import { z } from "zod"

/** What an interactive agent can do with the website the member sees. The names are the tools' names on the wire. */
export const PAGE_ACTION = {
  read: "read_page",
  currentView: "current_view",
  screenshot: "screenshot",
  navigate: "navigate",
  click: "click",
  type: "type",
  press: "press",
  scroll: "scroll",
  mark: "mark",
  unmark: "unmark",
  act: "act",
  show: "show",
} as const
export type PageAction = (typeof PAGE_ACTION)[keyof typeof PAGE_ACTION]

/** What an agent can ask about several products at once. Each product's own tools stand in a server of their own. */
export const SOURCE_ACTION = {
  list: "list_sources",
  compare: "compare",
} as const

/** The keys an agent can press on a page. */
export const PAGE_KEYS = ["Enter", "Escape", "Tab", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"] as const
export type PageKey = (typeof PAGE_KEYS)[number]

export const MARK_STYLES = ["highlight", "underline", "outline"] as const
export type MarkStyleName = (typeof MARK_STYLES)[number]

const MAX_TEXT = 10_000
const MAX_SCROLL = 10_000
const MAX_ADDRESS = 2048
const MAX_SOURCES = 8
const MAX_SEARCH = 200
const MAX_STEPS = 20

const nothing = z.strictObject({})
const webUrl = z.url({ protocol: /^https$/ }).max(MAX_ADDRESS)

/** Names one part of the page in exactly one way. */
const target = {
  handle: z.string().regex(/^e\d+-\d+$/).optional().describe("The handle of a control, as the latest read_page answered it."),
  name: z.string().trim().min(1).max(200).optional().describe("The name of a control as read_page writes it in quotes, or of a heading, picture or other labelled part. Needs no read_page before."),
  text: z.string().trim().min(1).max(500).optional().describe("Words exactly as they stand on the page."),
  record: z.string().trim().min(1).max(100).optional().describe("The id of a record as its address names it: a Mentat entry's or Benevox video's id, or a Fuseki item's code such as KWB-5."),
  nth: z.int().min(1).max(999).optional().describe("Which one, counted from the top of the page, when several fit."),
}
export type PageTargetInput = { readonly [Key in keyof typeof target]?: z.infer<(typeof target)[Key]> }
/** A field is named without its words, because `text` is what goes into it. */
const { text: _words, ...field } = target
const named = (target: PageTargetInput) => [target.handle, target.name, target.text, target.record].filter(value => value !== undefined).length === 1
const namedField = ({ handle, name, record }: PageTargetInput) => named({ handle, name, record })
const NAMED = "Name it with exactly one of handle, name, text and record."
const NAMED_FIELD = "Name the field with exactly one of handle, name and record."

const style = z.enum(MARK_STYLES).default("highlight").describe("highlight fills it, underline draws a line beneath its words, outline draws around it.")
const text = z.string().max(MAX_TEXT).describe("Replaces what the field holds. Empty text clears it. A date is written as 2026-12-31 and a time as 14:30.")
const enter = z.boolean().optional().describe("Presses Enter afterwards, which saves or sends many fields.")
const key = z.enum(PAGE_KEYS).describe("Goes to the control that has the keyboard.")
const deltaY = z.int().min(-MAX_SCROLL).max(MAX_SCROLL).describe("Pixels to scroll down. A negative number scrolls up.")
const mark = z.string().regex(/^m\d+$/).optional().describe("One mark, as mark answered it. Without it every mark of this session goes.")

const STEP_ACTIONS = ["navigate", "click", "type", "press", "scroll", "mark", "unmark"] as const
type StepAction = (typeof STEP_ACTIONS)[number]
/** What each action of a step takes beside what names its target. Agents read one flat object best. */
const STEP_FIELDS: Readonly<Record<StepAction, readonly string[]>> = {
  navigate: ["webUrl"], click: [], type: ["text", "enter"], press: ["key"], scroll: ["deltaY"], mark: ["style"], unmark: ["mark"],
}
const REQUIRED: Readonly<Partial<Record<StepAction, readonly string[]>>> = { navigate: ["webUrl"], type: ["text"], press: ["key"], scroll: ["deltaY"] }
const TARGETED = new Set<StepAction>(["click", "type", "mark"])

/** One step of `act`, written as its tool would be called, with the tool's name in `action`. */
const stepShape = z.strictObject({
  action: z.enum(STEP_ACTIONS),
  ...target,
  webUrl: webUrl.optional(),
  text: text.optional(),
  enter,
  key: key.optional(),
  deltaY: deltaY.optional(),
  style: z.enum(MARK_STYLES).optional().describe("For mark: highlight, the default, underline or outline."),
  mark,
}).superRefine((step, context) => {
  const given = Object.keys(step).filter(name => step[name as keyof typeof step] !== undefined && name !== "action")
  const targets = ["handle", "name", "record", "nth", ...step.action === "type" ? [] : ["text"]]
  const allowed = new Set([...STEP_FIELDS[step.action], ...TARGETED.has(step.action) ? targets : []])
  const extra = given.filter(name => !allowed.has(name))
  const missing = (REQUIRED[step.action] ?? []).filter(name => !given.includes(name))
  if (extra.length > 0) context.addIssue({ code: "custom", message: `${step.action} takes no ${extra.join(", ")}.` })
  if (missing.length > 0) context.addIssue({ code: "custom", message: `${step.action} needs ${missing.join(", ")}.` })
  const named = TARGETED.has(step.action) && [step.handle, step.name, step.action === "type" ? undefined : step.text, step.record].filter(value => value !== undefined).length !== 1
  if (named) context.addIssue({ code: "custom", message: step.action === "type" ? NAMED_FIELD : NAMED })
})

export type PageStep =
  | { readonly action: "navigate", readonly webUrl: string }
  | ({ readonly action: "click" } & PageTargetInput)
  | ({ readonly action: "type", readonly text: string, readonly enter?: boolean | undefined } & Omit<PageTargetInput, "text">)
  | { readonly action: "press", readonly key: PageKey }
  | { readonly action: "scroll", readonly deltaY: number }
  | ({ readonly action: "mark", readonly style: MarkStyleName } & PageTargetInput)
  | { readonly action: "unmark", readonly mark?: string | undefined }

/** One step of `act`, checked and in the shape of its action. */
export const pageStepSchema = stepShape.transform(step => ({ ...step, ...step.action === "mark" && { style: step.style ?? "highlight" } }) as PageStep)

export const pageInputSchema = {
  [PAGE_ACTION.read]: nothing,
  [PAGE_ACTION.currentView]: nothing,
  [PAGE_ACTION.screenshot]: nothing,
  [PAGE_ACTION.navigate]: z.strictObject({ webUrl: webUrl.describe("The full address of a page of a product's own website.") }),
  [PAGE_ACTION.click]: z.strictObject(target).refine(named, { error: NAMED }),
  [PAGE_ACTION.type]: z.strictObject({ ...field, text, enter }).refine(namedField, { error: NAMED_FIELD }),
  [PAGE_ACTION.press]: z.strictObject({ key }),
  [PAGE_ACTION.scroll]: z.strictObject({ deltaY }),
  [PAGE_ACTION.mark]: z.strictObject({ ...target, style }).refine(named, { error: NAMED }),
  [PAGE_ACTION.unmark]: z.strictObject({ mark }),
  [PAGE_ACTION.act]: z.strictObject({
    steps: z.array(pageStepSchema).min(1).max(MAX_STEPS).describe("Done in this order. The first one that fails ends it."),
    read: z.boolean().optional().describe("Answers what read_page would, once the last step is done."),
  }),
  [PAGE_ACTION.show]: z.strictObject({
    webUrl: webUrl.describe("The address of one record's own page: a Mentat canvas entry, a Fuseki work item or a Benevox video."),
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
