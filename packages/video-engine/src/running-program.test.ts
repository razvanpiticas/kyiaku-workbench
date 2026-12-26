import { tmpdir } from "node:os"

import { expect, test } from "vitest"

import { RunningProgram } from "./running-program.ts"

test("whoever takes the output of a program piece by piece gets all of it, also long after the program ended", async () => {
  const bytes = 60_000
  const program = new RunningProgram({ file: process.execPath, args: ["-e", `process.stdout.write(Buffer.alloc(${bytes}))`], folder: tmpdir() }, new AbortController().signal)
  const pieces = program.outputInPieces()
  await program.ended
  let taken = 0
  for await (const piece of pieces) taken += piece.length
  expect(taken).toBe(bytes)
})
