import { expect, test } from "vitest"

import { nextAction, type Row, type RowStatus, type Tool } from "./setup.ts"

const row = (tool: Tool, status: RowStatus, version?: string): Row => ({ tool, status, prerequisites: [], ...(version && { version }) })

test.each([
  [row("claude-code", "installed", "1.0.0"), "signIn"],
  [row("codex", "missing"), "install"],
  [row("last30days", "missing"), "install"],
  [row("treg", "disconnected"), "connect"],
  [row("background-routines", "installed", "0.1.0"), "enable"],
  [row("codex", "ready", "1.0.0"), "test"],
  [row("codex", "working"), undefined],
  [row("codex", "cancelled"), "install"],
  [row("codex", "cancelled", "1.0.0"), "signIn"],
  [row("treg", "failed"), "connect"],
  [row("treg", "cancelled"), "connect"],
  // The account name is there only while the access is.
  [{ ...row("treg", "cancelled"), accountLabel: "member@example.test" }, "test"],
])("%o needs %s next", (current, next) => {
  expect(nextAction(current)).toBe(next)
})
