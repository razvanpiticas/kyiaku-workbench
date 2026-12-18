import { expect, test } from "vitest"

import { SetupOperations, type SetupOperation } from "./setup.ts"

const install: SetupOperation = { operationId: "1", device: "pc", profile: "claude-code/default", tool: "codex", action: "install" }

test("the same step joins the one that is running", () => {
  const operations = new SetupOperations()
  expect(operations.admit(install)).toEqual({ kind: "started" })
  expect(operations.admit({ ...install, operationId: "2" })).toEqual({ kind: "joined", operationId: "1" })
})

test("an installation is shared by every profile on the computer", () => {
  const operations = new SetupOperations()
  operations.admit(install)
  expect(operations.admit({ ...install, operationId: "2", profile: "codex/default" })).toEqual({ kind: "joined", operationId: "1" })
  expect(operations.admit({ ...install, operationId: "3", profile: "codex/default", action: "signIn" })).toEqual({ kind: "busy", running: install })
})

test("profiles sign in independently, and so do other tools and computers", () => {
  const operations = new SetupOperations()
  operations.admit({ ...install, action: "signIn" })
  expect(operations.admit({ ...install, operationId: "2", action: "signIn", profile: "codex/default" })).toEqual({ kind: "started" })
  expect(operations.admit({ ...install, operationId: "3", tool: "claude-code" })).toEqual({ kind: "started" })
  expect(operations.admit({ ...install, operationId: "4", device: "laptop" })).toEqual({ kind: "started" })
})

test("an ended operation accepts nothing more and frees its place", () => {
  const operations = new SetupOperations()
  operations.admit(install)
  expect(operations.accepts("1")).toBe(true)
  operations.release("1")
  expect(operations.accepts("1")).toBe(false)
  expect(operations.admit({ ...install, operationId: "2" })).toEqual({ kind: "started" })
})
