import { expect, test } from "vitest"

import { ProgramStatus, type Activity } from "./program-status.ts"

function terminal() {
  const said: (Activity | undefined)[] = []
  const status = new ProgramStatus(activity => said.push(activity))
  return { status, said }
}

test("a program hears that its terminal listens, and the answer itself is no question", () => {
  const { status, said } = terminal()
  expect(status.hear("?")).toBe(true)
  expect(status.hear("?:states=idle,working:kinds=permission")).toBe(false)
  expect(said).toEqual([])
})

test("what both agents say becomes work, a question or rest", () => {
  const { status, said } = terminal()
  for (const words of ["state=working:app=claude-code", "state=blocked:app=codex:kind=permission:msg=YQ==", "state=done:app=codex", "state=idle", "state=error"]) status.hear(words)
  expect(said).toEqual(["working", "waiting", "resting", "resting", "resting"])
  for (const words of ["state=dancing", "", "app=codex", "state=constructor"]) expect(status.hear(words)).toBe(false)
  expect(said).toHaveLength(5)
})

test("several programs in one terminal count together, and a question comes first", () => {
  const { status, said } = terminal()
  status.hear("state=working:id=one")
  status.hear("state=blocked:id=two")
  status.hear("state=idle:id=one")
  expect(said.at(-1)).toBe("waiting")
  status.hear("state=clear:id=two")
  expect(said.at(-1)).toBe("resting")
  status.hear("state=clear")
  expect(said.at(-1)).toBeUndefined()
  status.hear("state=working")
  status.forget()
  expect(said.at(-1)).toBeUndefined()
})
