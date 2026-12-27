import { MOST_SAID } from "@workbench/contracts"
import { expect, test } from "vitest"

import { shortened } from "./failure-words.ts"
import { ProgramStatus, type Said } from "./program-status.ts"

function terminal() {
  const said: (Said | undefined)[] = []
  const status = new ProgramStatus(now => said.push(now))
  return { status, said }
}

test("a program hears that its terminal listens, and the answer itself is no question", () => {
  const { status, said } = terminal()
  expect(status.speaks).toBe(false)
  expect(status.hear("?:states=idle,working:kinds=permission")).toBe(false)
  expect(status.speaks).toBe(false)
  expect(status.hear("?")).toBe(true)
  expect(status.speaks).toBe(true)
  expect(said).toEqual([])
})

test("what both agents say becomes work, a question, rest or a failure", () => {
  const { status, said } = terminal()
  for (const words of ["state=working:app=claude-code", "state=blocked:app=codex:kind=permission:msg=YQ==", "state=done:app=codex", "state=idle", "state=error"]) status.hear(words)
  expect(said.map(now => now?.activity)).toEqual(["working", "waiting", "resting", "resting", "failed"])
  for (const words of ["state=dancing", "", "app=codex", "state=constructor"]) expect(status.hear(words)).toBe(false)
  expect(said).toHaveLength(5)
})

test("a failure comes with the agent's own words, and an agent without a sign-in has failed too", () => {
  const { status, said } = terminal()
  const sent = (words: string) => btoa(String.fromCharCode(...new TextEncoder().encode(words)))
  status.hear(`state=error:app=claude-code:msg=${sent("You've hit your 5-hour limit · resets 4pm")}`)
  status.hear(`state=blocked:kind=auth:msg=${sent("Not logged in · Please run /login")}`)
  status.hear("state=error:app=codex")
  status.hear("state=error:msg=%")
  expect(said).toEqual([
    { activity: "failed", message: "You've hit your 5-hour limit · resets 4pm" }, { activity: "failed", message: "Not logged in · Please run /login" }, { activity: "failed" }, { activity: "failed" },
  ])
})

test("a long failure is cut to what the product keeps, which counts an emoji as two, and never in the middle of one", () => {
  expect(shortened("Too many requests")).toBe("Too many requests")
  expect(shortened(`⏳${"a".repeat(300)}`)).toHaveLength(MOST_SAID)
  expect(shortened(`🚫${"a".repeat(300)}`)).toHaveLength(MOST_SAID)
  expect(shortened(`${"a".repeat(MOST_SAID - 1)}🚫`)).toBe("a".repeat(MOST_SAID - 1))
})

test("several programs in one terminal count together, and a question comes first", () => {
  const { status, said } = terminal()
  const last = () => said.at(-1)?.activity
  status.hear("state=working:id=one")
  status.hear("state=blocked:id=two")
  status.hear("state=idle:id=one")
  expect(last()).toBe("waiting")
  status.hear("state=clear:id=two")
  expect(last()).toBe("resting")
  status.hear("state=clear")
  expect(said.at(-1)).toBeUndefined()
  status.hear("state=working")
  status.forget()
  expect(said.at(-1)).toBeUndefined()
  expect(status.speaks).toBe(false)
})
