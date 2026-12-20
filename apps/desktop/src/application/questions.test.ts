import type { ConsoleQuestion } from "@workbench/contracts"
import { beforeEach, expect, test } from "vitest"

import { Questions } from "./questions.ts"

const [TAB, OTHER] = ["aaaaaaaa-1111-4111-8111-111111111111", "bbbbbbbb-1111-4111-8111-111111111111"] as const
const QUESTION = { question: "Who should approve the menu?", options: ["Me", "Ramona", "Someone else"] }
const never = new AbortController().signal

let questions: Questions
let shown: Map<string, ConsoleQuestion[]>

beforeEach(() => {
  shown = new Map()
  let place = 10
  questions = new Questions({ order: () => ++place, publish: ({ session, questions }) => shown.set(session, questions), waitMs: 200 })
  questions.begin(TAB)
  questions.begin(OTHER)
})

/** Lets the question reach the console. */
const asked = async (session: string) => {
  while (!shown.get(session)?.some(({ state }) => state === "open")) await Promise.resolve()
  return shown.get(session)?.find(({ state }) => state === "open")?.id ?? ""
}

test("the agent gets the text of the button that the member pressed, and the console keeps it", async () => {
  const answer = questions.of(TAB).ask(QUESTION, never)
  const id = await asked(TAB)
  expect(shown.get(TAB)).toEqual([{ id, at: 11, ...QUESTION, state: "open" }])
  questions.answer(id, 1)
  expect(await answer).toEqual({ ok: true, value: { answer: "Ramona" } })
  expect(shown.get(TAB)).toEqual([{ id, at: 11, ...QUESTION, state: "answered", answer: 1 }])
  // A second press changes nothing.
  questions.answer(id, 0)
  expect(shown.get(TAB)?.[0]?.answer).toBe(1)
})

test("a press that fits no button, or another tab's question, answers nothing", async () => {
  const answer = questions.of(TAB).ask(QUESTION, never)
  const id = await asked(TAB)
  questions.answer(id, 3)
  questions.answer(crypto.randomUUID(), 0)
  expect(shown.get(TAB)?.[0]?.state).toBe("open")
  questions.answer(id, 2)
  expect(await answer).toMatchObject({ ok: true, value: { answer: "Someone else" } })
  expect(shown.get(OTHER)).toEqual([])
})

test("a question that the agent stops waiting for, or nobody answers, is withdrawn", async () => {
  const stop = new AbortController()
  const cancelled = questions.of(TAB).ask(QUESTION, stop.signal)
  const id = await asked(TAB)
  stop.abort()
  expect(await cancelled).toMatchObject({ ok: false, error: { code: "cancelled" } })
  expect(shown.get(TAB)?.[0]).toMatchObject({ id, state: "withdrawn" })
  questions.answer(id, 0)
  expect(shown.get(TAB)?.[0]).not.toHaveProperty("answer")
  expect(await questions.of(TAB).ask(QUESTION, never)).toMatchObject({ ok: false, error: { code: "timeout", reason: expect.stringContaining("didn't press") } })
})

test("a new agent in the tab starts without questions, and the old one hears that its question went", async () => {
  const answer = questions.of(TAB).ask(QUESTION, never)
  await asked(TAB)
  questions.begin(TAB)
  expect(await answer).toMatchObject({ ok: false, error: { reason: "The question went away with the session." } })
  expect(shown.get(TAB)).toEqual([])
})
