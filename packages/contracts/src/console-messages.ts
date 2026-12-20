import { z } from "zod"

/** What an agent can put into the member's console. The names are the tools' names on the wire. */
export const MESSAGE_ACTION = {
  list: "show_list",
  ask: "ask",
} as const

/** A message is data that the window sets as text. These keep it short enough to read and few enough to look through. */
export const MESSAGE_LIMITS = {
  title: 120,
  summary: 40,
  code: 40,
  rowTitle: 200,
  state: 40,
  rows: 25,
  question: 300,
  option: 40,
  options: 4,
  /** Lists and questions that one tab keeps. Older ones leave the console. */
  kept: 40,
} as const

/**
 * How long a question waits for the member. Claude Code ends a call to a local tool server that stays silent for 30 minutes,
 * so the answer that nobody pressed anything comes before that. Codex is given the same limit and a minute more.
 */
export const QUESTION_WAIT_MS = 25 * 60_000

/** Control characters, and those that turn the direction of text around, could make a message say what it doesn't. */
const CONTROL = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u
const plain = (max: number) => z.string().trim().min(1).max(max).refine(text => !CONTROL.test(text), { error: "Write plain text without control characters." })
const webUrl = z.url({ protocol: /^https$/ }).max(2048)

export const messageInputSchema = {
  [MESSAGE_ACTION.list]: z.strictObject({
    title: plain(MESSAGE_LIMITS.title).describe("What the list shows, with its product and project, such as Fuseki · A08 smoke."),
    summary: plain(MESSAGE_LIMITS.summary).optional().describe("A short word about the whole list, such as 4 open."),
    rows: z.array(z.strictObject({
      webUrl: webUrl.describe("The own page of the record: a Mentat canvas entry, a Fuseki work item or a Benevox video."),
      title: plain(MESSAGE_LIMITS.rowTitle).describe("The record's title."),
      code: plain(MESSAGE_LIMITS.code).optional().describe("The record's short name, such as a Fuseki item's code. A Fuseki item gets its code without it."),
      state: plain(MESSAGE_LIMITS.state).optional().describe("Its state, such as To do."),
    })).min(1).max(MESSAGE_LIMITS.rows).describe("In the order the member should read them."),
  }),
  [MESSAGE_ACTION.ask]: z.strictObject({
    question: plain(MESSAGE_LIMITS.question).describe("One question, as the member should read it."),
    options: z.array(plain(MESSAGE_LIMITS.option)).min(2).max(MESSAGE_LIMITS.options)
      .refine(options => new Set(options.map(option => option.toLowerCase())).size === options.length, { error: "Give every answer once." })
      .describe("The answers, each a button. The first one stands out."),
  }),
} as const
export type ListInput = z.infer<(typeof messageInputSchema)[typeof MESSAGE_ACTION.list]>
export type QuestionInput = z.infer<(typeof messageInputSchema)[typeof MESSAGE_ACTION.ask]>

/** Its place among the messages of its tab. A later one has a higher number. */
export const messagePlaceSchema = z.int().min(1)

/** A list that an agent put into the console. Its rows are records, which say how each one was shown. */
export const consoleListSchema = z.strictObject({
  id: z.uuid(),
  at: messagePlaceSchema,
  title: z.string().min(1).max(MESSAGE_LIMITS.title),
  summary: z.string().min(1).max(MESSAGE_LIMITS.summary).optional(),
})
export type ConsoleList = z.infer<typeof consoleListSchema>

export const QUESTION_STATE = {
  open: "open",
  answered: "answered",
  /** The agent stopped waiting, or nobody answered in time. */
  withdrawn: "withdrawn",
} as const

export const consoleQuestionSchema = z.strictObject({
  id: z.uuid(),
  at: messagePlaceSchema,
  question: z.string().min(1).max(MESSAGE_LIMITS.question),
  options: z.array(z.string().min(1).max(MESSAGE_LIMITS.option)).min(2).max(MESSAGE_LIMITS.options),
  state: z.enum(QUESTION_STATE),
  /** The option that the member pressed, by its place. */
  answer: z.int().min(0).max(MESSAGE_LIMITS.options - 1).optional(),
})
export type ConsoleQuestion = z.infer<typeof consoleQuestionSchema>

export const questionAnswerSchema = z.strictObject({ question: z.uuid(), option: z.int().min(0).max(MESSAGE_LIMITS.options - 1) })
