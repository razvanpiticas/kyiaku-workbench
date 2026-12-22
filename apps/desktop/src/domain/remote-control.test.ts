import { expect, test } from "vitest"

import { remoteControl } from "./remote-control.ts"

test.each(["remote-debugging-port", "remote-debugging-pipe", "remote-debugging-io-pipes"])("a released Workbench refuses %s", name => {
  expect(remoteControl(true, candidate => candidate === name)).toBe(name)
  // Playwright drives test builds through it.
  expect(remoteControl(false, candidate => candidate === name)).toBeUndefined()
})

test("a released Workbench starts with any other switch", () => {
  expect(remoteControl(true, name => ["user-data-dir", "helper"].includes(name))).toBeUndefined()
})
