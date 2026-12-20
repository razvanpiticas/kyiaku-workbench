import { expect, test } from "vitest"

import { remoteControl } from "./remote-control.ts"

test.each(["remote-debugging-port", "remote-debugging-pipe", "remote-debugging-io-pipes"])("a released Workbench refuses %s", name => {
  expect(remoteControl("production", candidate => candidate === name)).toBe(name)
  // Playwright drives test builds through it.
  expect(remoteControl("test", candidate => candidate === name)).toBeUndefined()
})

test("a released Workbench starts with any other switch", () => {
  expect(remoteControl("production", name => ["user-data-dir", "helper"].includes(name))).toBeUndefined()
})
