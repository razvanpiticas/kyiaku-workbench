import { Terminal } from "@xterm/xterm"
import { afterEach, beforeEach, describe, expect, test } from "vitest"

import screens from "../../../../tests/fixtures/input-lines.json"
import { inputLine } from "./input-line.ts"

let terminal: Terminal
beforeEach(() => { terminal = new Terminal({ cols: 100, rows: 34, allowProposedApi: true }) })
afterEach(() => terminal.dispose())

/** Draws these rows below what scrolled away, and puts the cursor at its place among them. */
async function read(rows: readonly string[], [column = 0, row = 0]: readonly number[], scrolled = 0) {
  const up = rows.length - 1 - row
  const place = `${up ? `\x1b[${up}A` : ""}\r${column ? `\x1b[${column}C` : ""}`
  await new Promise<void>(resolve => terminal.write(`${"❯ earlier\r\n".repeat(scrolled)}${rows.join("\r\n")}${place}`, resolve))
  return inputLine(terminal.buffer.active)
}

/** Written down by tests/native/handing.spec.ts with the real agents. */
describe.each(screens)("$agent, $name", ({ rows, cursor, line }) => {
  test("is read as it was drawn", async () => { expect(await read(rows, cursor)).toEqual(line) })
  test("is read below a screen that scrolled", async () => { expect(await read(rows, cursor, 50)).toEqual(line) })
})

const RULE = "─".repeat(20)

test.each([
  ["a message that begins with empty rows", [RULE, "❯ ", "  ", "  later", RULE], [2, 1], "Text"],
  ["a question of the agent", [RULE, "  Do you want to proceed?", "  ❯ 1. Yes", "    2. No"], [2, 2], "Unread"],
  ["a shell", ["PS C:\\one> git status"], [21, 0], "Unread"],
] as const)("%s", async (_, rows, cursor, holds) => {
  expect((await read(rows, cursor)).holds).toBe(holds)
})

test.each([
  ["with words behind it", "❯ [⧉ In notes for the week.md] cut my", "  video", { holds: "Text", letters: 10 }],
  ["alone", "❯ [⧉ In notes for the week.md]", undefined, { holds: "Empty", letters: 0 }],
  ["with brackets in its name and words behind it", "❯ [⧉ In [[...slug]].tsx] cut my", "  [first] video", { holds: "Text", letters: 17 }],
  ["with brackets in its name, alone", "❯ [⧉ In [id].tsx]", undefined, { holds: "Empty", letters: 0 }],
] as const)("the file that is open in the member's editor, which nobody typed, %s", async (_, first, next, line) => {
  expect(await read([RULE, first, ...next === undefined ? [] : [next], RULE], [2, 1])).toEqual(line)
})
