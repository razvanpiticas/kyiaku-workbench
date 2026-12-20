import { expect, test } from "vitest"
import { z } from "zod"

import { PAGE_ACTION, pageInputSchema } from "./page-actions.ts"

const act = pageInputSchema[PAGE_ACTION.act]

test("every page tool takes one flat object, which both agents show their model as it is", () => {
  for (const [name, schema] of Object.entries(pageInputSchema)) {
    const json = JSON.stringify(z.toJSONSchema(schema, { io: "input" }))
    expect(JSON.parse(json), name).toMatchObject({ type: "object" })
    expect(json, name).not.toMatch(/"(anyOf|oneOf|allOf)"/)
  }
})

test("a step of act is written as its tool would be called, and gets what it lacks named", () => {
  expect(act.parse({ steps: [{ action: "mark", text: "Launch" }, { action: "type", name: "Title", text: "Next", enter: true }] }).steps)
    .toEqual([{ action: "mark", text: "Launch", style: "highlight" }, { action: "type", name: "Title", text: "Next", enter: true }])
  const problems = (step: object) => act.safeParse({ steps: [step] }).error?.issues.map(({ message }) => message)
  expect(problems({ action: "press" })).toEqual(["press needs key."])
  expect(problems({ action: "scroll", deltaY: 10, name: "Save" })).toEqual(["scroll takes no name."])
  expect(problems({ action: "click", name: "Save", text: "Save" })).toEqual(["Name it with exactly one of handle, name, text and record."])
  expect(problems({ action: "type", text: "Next" })).toEqual(["Name the field with exactly one of handle, name and record."])
  expect(problems({ action: "click", selector: "#delete" })?.[0]).toContain("selector")
})
